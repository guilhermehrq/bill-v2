import { getInvoiceByMonth, listInvoicesForCard } from "@/features/cards/invoice-queries";
import type { DerivedInvoiceStatus } from "@/features/cards/invoice-status";
import { searchTransactions } from "@/features/transactions/list-queries";
import { bankReferenceMonth } from "./bank-invoice";
import { extractStatementFromPdf, proposeOperations } from "./gemini";
import { matchStatement, verifyStatementTotal, type AppTx } from "./matching";
import { saveProposal } from "./proposals";
import { classifyInvoiceRisk, riskLabel } from "./risk";
import type { Operation, StoredOperation } from "./schemas";

const MIN_MATCH_RATE = 0.5;

export type AnalysisSummary = {
  appTotalCents: number;
  statementTotalCents: number;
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

type Row = Awaited<ReturnType<typeof searchTransactions>>["items"][number];

async function loadInvoiceRows(userId: string, invoiceId: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 0; page < 50; page++) {
    const res = await searchTransactions(userId, { invoiceIds: [invoiceId] }, page);
    rows.push(...res.items);
    if (!res.hasMore) break;
  }
  return rows;
}

const signed = (r: Row) => (r.type === "income" ? -r.amountCents : r.amountCents);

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
    amountCents: signed(r),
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

  const notes = [...proposed.notes];
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  const stored: StoredOperation[] = [];

  for (const op of proposed.operations) {
    const destinationId =
      op.type === "create"
        ? op.fields.invoiceId
        : op.type === "update"
          ? op.changes.invoiceId
          : undefined;
    if (destinationId && !invoiceById.has(destinationId)) {
      notes.push(`Operação ${op.id} descartada: fatura de destino não pertence a este cartão.`);
      continue;
    }

    let before: unknown = null;
    let effectCents = 0;
    if (op.type === "create") {
      const f = op.fields;
      const isFirstOrSingle = !f.installmentNumber || f.installmentNumber === 1;
      if (isFirstOrSingle) {
        const dest = invoiceById.get(f.invoiceId);
        if (dest && bankReferenceMonth(f.date, detail.cardClosingDay) !== dest.referenceMonth) {
          notes.push(
            `Operação ${op.id} descartada: a data ${f.date} cai em outra fatura pela regra do banco.`,
          );
          continue;
        }
      }
      effectCents =
        f.invoiceId === p.invoiceId ? (f.kind === "income" ? -f.amountCents : f.amountCents) : 0;
    } else {
      const row = rowById.get(op.transactionId);
      if (!row) {
        notes.push(`Operação ${op.id} descartada: lançamento não pertence a esta fatura.`);
        continue;
      }
      before = {
        description: row.description,
        amountCents: signed(row),
        date: row.date,
        invoiceId: p.invoiceId,
        installmentNumber: row.installmentNumber,
        installmentTotal: row.installmentTotal,
        categories: row.categories.map((c) => ({ categoryId: c.id, amountCents: c.amountCents })),
      };
      const current = signed(row);
      if (op.type === "delete") {
        effectCents = -current;
      } else if (op.changes.invoiceId && op.changes.invoiceId !== p.invoiceId) {
        effectCents = -current;
      } else if (op.changes.amountCents !== undefined) {
        effectCents = (row.type === "income" ? -1 : 1) * op.changes.amountCents - current;
      }
    }

    const statuses: DerivedInvoiceStatus[] = [detail.status];
    if (destinationId) {
      const dest = invoiceById.get(destinationId);
      if (dest) statuses.push(dest.status);
    }
    const alertStatuses = statuses.filter((s) => classifyInvoiceRisk(s) === "alert");
    const labels = [
      ...new Set(alertStatuses.map((s) => riskLabel(s)).filter((l): l is string => !!l)),
    ];

    stored.push({
      ...op,
      risk: alertStatuses.length > 0 ? "alert" : "normal",
      riskLabel: labels.length > 0 ? labels.join(" / ") : null,
      before,
      effectCents,
    });
  }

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
