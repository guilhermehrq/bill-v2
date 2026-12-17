import { getInvoiceByMonth, listInvoicesForCard } from "@/features/cards/invoice-queries";
import { buildStoredOperations, loadInvoiceRows, signedAmount } from "./build-operations";
import { extractStatementFromPdf, proposeOperations } from "./gemini";
import { matchStatement, verifyStatementTotal, type AppTx } from "./matching";
import { saveProposal } from "./proposals";
import type { Operation, StoredOperation } from "./schemas";

const MIN_MATCH_RATE = 0.5;

export type AnalysisSummary = {
  appTotalCents: number;
  statementTotalCents: number | null;
  matchedCount: number;
  operations: StoredOperation[];
  notes: string[];
};

export type AnalyzeResult =
  | { ok: true; proposalId: string; summary: AnalysisSummary }
  | {
      ok: false;
      code: "mismatch_total" | "no_lines" | "wrong_invoice" | "invoice_not_found" | "ai_error";
      message: string;
    };

export async function analyzeInvoicePdf(p: {
  userId: string;
  cardId: string;
  invoiceId: string;
  pdf: Uint8Array;
}): Promise<AnalyzeResult> {
  const invoices = await listInvoicesForCard(p.userId, p.cardId);
  const target = invoices.find((i) => i.id === p.invoiceId);
  const detail = target ? await getInvoiceByMonth(p.userId, p.cardId, target.referenceMonth) : null;
  if (!target || !detail) {
    return {
      ok: false,
      code: "invoice_not_found",
      message: "Fatura não encontrada para este cartão.",
    };
  }

  const rows = await loadInvoiceRows(p.userId, p.invoiceId);
  const txs: AppTx[] = rows.map((r) => ({
    id: r.id,
    date: r.date,
    description: r.description,
    amountCents: signedAmount(r),
    installmentNumber: r.installmentNumber,
    installmentTotal: r.installmentTotal,
  }));

  let statement;
  try {
    statement = await extractStatementFromPdf(p.pdf);
  } catch (err) {
    return {
      ok: false,
      code: "ai_error",
      message: err instanceof Error ? err.message : "Falha na IA.",
    };
  }

  if (statement.lines.length === 0) {
    return { ok: false, code: "no_lines", message: "Não encontrei lançamentos no PDF." };
  }
  const check = verifyStatementTotal(statement);
  if (!check.ok) {
    return {
      ok: false,
      code: "mismatch_total",
      message: `A soma das linhas lidas (${check.sumCents}) difere do total do PDF (${check.totalCents}). Nada foi proposto.`,
    };
  }
  if (statement.dueDate !== detail.dueDate) {
    return {
      ok: false,
      code: "wrong_invoice",
      message: `O PDF vence em ${statement.dueDate}, mas esta fatura vence em ${detail.dueDate}.`,
    };
  }

  const match = matchStatement(statement.lines, txs);
  // Quase nada casou: provavelmente é o PDF de outro cartão com o mesmo vencimento.
  if (txs.length > 0 && match.matched.length / statement.lines.length < MIN_MATCH_RATE) {
    return {
      ok: false,
      code: "wrong_invoice",
      message:
        "Quase nenhum lançamento do PDF confere com esta fatura. Confira se o PDF é deste cartão.",
    };
  }
  let proposed: { operations: Operation[]; notes: string[] };
  try {
    proposed = await proposeOperations({
      cardId: p.cardId,
      invoiceId: p.invoiceId,
      userId: p.userId,
      statement,
      match,
      invoices: invoices.map((i) => ({
        id: i.id,
        referenceMonth: i.referenceMonth,
        status: i.status,
      })),
    });
  } catch (err) {
    return {
      ok: false,
      code: "ai_error",
      message: err instanceof Error ? err.message : "Falha na IA.",
    };
  }

  const built = await buildStoredOperations({
    userId: p.userId,
    cardId: p.cardId,
    invoiceId: p.invoiceId,
    operations: proposed.operations,
  });
  if (!built.ok) return built;
  const stored = built.operations;
  const notes = [...proposed.notes, ...built.notes];

  const payload = {
    cardId: p.cardId,
    invoiceId: p.invoiceId,
    statementTotalCents: statement.statementTotalCents,
    appTotalCents: detail.totalCents,
    operations: stored,
    notes,
  };
  const saved = await saveProposal(p.userId, "invoice-pdf", payload);

  return {
    ok: true,
    proposalId: saved.id,
    summary: {
      appTotalCents: detail.totalCents,
      statementTotalCents: statement.statementTotalCents,
      matchedCount: match.matched.length,
      operations: stored,
      notes,
    },
  };
}
