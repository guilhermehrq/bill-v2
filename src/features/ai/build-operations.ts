import { getInvoiceByMonth, listInvoicesForCard } from "@/features/cards/invoice-queries";
import type { DerivedInvoiceStatus } from "@/features/cards/invoice-status";
import { searchTransactions } from "@/features/transactions/list-queries";
import { bankReferenceMonth } from "./bank-invoice";
import { classifyInvoiceRisk, riskLabel } from "./risk";
import type { Operation, StoredOperation } from "./schemas";

export type InvoiceRow = Awaited<ReturnType<typeof searchTransactions>>["items"][number];

export async function loadInvoiceRows(userId: string, invoiceId: string): Promise<InvoiceRow[]> {
  const rows: InvoiceRow[] = [];
  for (let page = 0; page < 50; page++) {
    const res = await searchTransactions(userId, { invoiceIds: [invoiceId] }, page);
    rows.push(...res.items);
    if (!res.hasMore) break;
  }
  return rows;
}

export const signedAmount = (r: InvoiceRow) =>
  r.type === "income" ? -r.amountCents : r.amountCents;

export type BuildResult =
  | {
      ok: true;
      operations: StoredOperation[];
      notes: string[];
      invoice: {
        id: string;
        referenceMonth: string;
        totalCents: number;
        status: DerivedInvoiceStatus;
      };
    }
  | { ok: false; code: "invoice_not_found"; message: string };

/**
 * Valida e enriquece operações propostas para uma fatura: descarta o que não é deste
 * cartão/fatura, calcula risco, `before` e efeito no total. Só lê dados do usuário.
 */
export async function buildStoredOperations(p: {
  userId: string;
  cardId: string;
  invoiceId: string;
  operations: Operation[];
}): Promise<BuildResult> {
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
  const notes: string[] = [];
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  const stored: StoredOperation[] = [];

  for (const op of p.operations) {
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
        amountCents: signedAmount(row),
        date: row.date,
        invoiceId: p.invoiceId,
        installmentNumber: row.installmentNumber,
        installmentTotal: row.installmentTotal,
        categories: row.categories.map((c) => ({ categoryId: c.id, amountCents: c.amountCents })),
      };
      const current = signedAmount(row);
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

  return {
    ok: true,
    operations: stored,
    notes,
    invoice: {
      id: detail.id,
      referenceMonth: detail.referenceMonth,
      totalCents: detail.totalCents,
      status: detail.status,
    },
  };
}
