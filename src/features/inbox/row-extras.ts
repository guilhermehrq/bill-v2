import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { creditCards, transactions } from "@/db/schema";
import { bankReferenceMonth } from "@/features/ai/bank-invoice";
import { classifyInvoiceRisk, riskLabel } from "@/features/ai/risk";
import { listInvoicesForCard } from "@/features/cards/invoice-queries";
import type { InboxRow } from "./inbox-query";
import type { RowExtras } from "./components/inbox-row";

type Option = { id: string; name: string };

const monthLabel = (ref: string) => `${ref.slice(5, 7)}/${ref.slice(0, 4)}`;

// Dados de apoio de cada linha (nomes, lançamentos candidatos, faturas e risco). Só do usuário
// da sessão; nada de `raw`.
export async function loadRowExtras(
  userId: string,
  rows: InboxRow[],
  accounts: Option[],
  cards: Option[],
): Promise<Record<string, RowExtras>> {
  const candidateIds = [
    ...new Set(rows.flatMap((r) => r.suggestion?.candidates.map((c) => c.transactionId) ?? [])),
  ];
  const txs = candidateIds.length
    ? await db
        .select({
          id: transactions.id,
          description: transactions.description,
          date: transactions.date,
          amountCents: transactions.amountCents,
        })
        .from(transactions)
        .where(and(eq(transactions.userId, userId), inArray(transactions.id, candidateIds)))
    : [];
  const txById = new Map(txs.map((t) => [t.id, t]));

  const cardIds = [...new Set(rows.map((r) => r.creditCardId).filter((x): x is string => !!x))];
  const closing = new Map<string, number>();
  const invoicesByCard = new Map<string, Awaited<ReturnType<typeof listInvoicesForCard>>>();
  if (cardIds.length) {
    const cs = await db
      .select({ id: creditCards.id, closingDay: creditCards.closingDay })
      .from(creditCards)
      .where(and(eq(creditCards.userId, userId), inArray(creditCards.id, cardIds)));
    for (const c of cs) closing.set(c.id, c.closingDay);
    for (const id of cardIds) invoicesByCard.set(id, await listInvoicesForCard(userId, id));
  }

  const out: Record<string, RowExtras> = {};
  for (const r of rows) {
    const cardId = r.creditCardId;
    const candidates: RowExtras["candidates"] = {};
    for (const c of r.suggestion?.candidates ?? []) {
      const t = txById.get(c.transactionId);
      if (t) {
        candidates[t.id] = {
          description: t.description,
          date: t.date,
          amountCents: Number(t.amountCents),
        };
      }
    }

    let invoices: RowExtras["invoices"] = [];
    let defaultInvoiceId: string | null = null;
    let risk: string | null = null;
    if (cardId) {
      const all = invoicesByCard.get(cardId) ?? [];
      invoices = all
        .filter((i) => i.status !== "paid")
        .reverse()
        .map((i) => ({ id: i.id, label: monthLabel(i.referenceMonth) }));
      const day = closing.get(cardId);
      const ref = day ? bankReferenceMonth(r.effectiveDate, day) : null;
      const target = ref ? all.find((i) => i.referenceMonth === ref) : undefined;
      defaultInvoiceId = target && target.status !== "paid" ? target.id : null;
      if (target && classifyInvoiceRisk(target.status) === "alert") {
        risk = `${riskLabel(target.status)} (${monthLabel(target.referenceMonth)})`;
      }
    }

    out[r.id] = {
      destinationName:
        (r.accountId ? accounts.find((a) => a.id === r.accountId)?.name : null) ??
        (cardId ? cards.find((c) => c.id === cardId)?.name : null) ??
        "—",
      destinationKind: cardId ? "card" : "account",
      candidates,
      invoices,
      defaultInvoiceId,
      risk,
    };
  }
  return out;
}
