import { and, between, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bankEntries,
  creditCardInvoices,
  importMappings,
  transactions,
  type BankEntryRow,
} from "@/db/schema";
import type { SpecialCtx } from "./special-cases";

const shift = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// Consulta o que `detectSpecialCase` precisa. Tudo filtrado por userId; só leitura.
export async function loadSpecialCtx(
  userId: string,
  entry: BankEntryRow,
  hasLinkCandidate = false,
): Promise<SpecialCtx> {
  if (entry.userId !== userId) {
    return {
      invoices: [],
      manualPayments: [],
      counterEntries: [],
      recentCardPurchases: [],
      hasLinkCandidate,
    };
  }
  const d = entry.effectiveDate;

  const mappedCards = await db
    .select({ id: importMappings.targetId })
    .from(importMappings)
    .where(
      and(
        eq(importMappings.userId, userId),
        eq(importMappings.source, "pluggy"),
        eq(importMappings.targetType, "card"),
      ),
    );
  const cardIds = mappedCards.map((c) => c.id).filter((id): id is string => id !== null);

  const invoices =
    entry.direction === "out" && entry.accountId && cardIds.length > 0
      ? (
          await db
            .select({
              invoiceId: creditCardInvoices.id,
              cardId: creditCardInvoices.creditCardId,
              total: creditCardInvoices.totalCents,
              paid: creditCardInvoices.paidCents,
              dueDate: creditCardInvoices.dueDate,
            })
            .from(creditCardInvoices)
            .where(
              and(
                eq(creditCardInvoices.userId, userId),
                inArray(creditCardInvoices.creditCardId, cardIds),
                gt(creditCardInvoices.totalCents, creditCardInvoices.paidCents),
                between(creditCardInvoices.dueDate, shift(d, -10), shift(d, 10)),
              ),
            )
        ).map((r) => ({
          invoiceId: r.invoiceId,
          cardId: r.cardId,
          outstandingCents: Number(r.total) - Number(r.paid),
          dueDate: r.dueDate,
        }))
      : [];

  const manualPayments =
    entry.direction === "out" && entry.accountId
      ? (
          await db
            .select({
              id: transactions.id,
              accountId: transactions.accountId,
              amountCents: transactions.amountCents,
              date: transactions.date,
            })
            .from(transactions)
            .where(
              and(
                eq(transactions.userId, userId),
                eq(transactions.accountId, entry.accountId),
                eq(transactions.type, "expense"),
                eq(transactions.amountCents, entry.amountCents),
                isNull(transactions.sourceExternalId),
                sql`${transactions.tags} @> ARRAY['pagamento-fatura']::text[]`,
                between(transactions.date, shift(d, -5), shift(d, 5)),
              ),
            )
        ).flatMap((r) => (r.accountId ? [{ ...r, accountId: r.accountId }] : []))
      : [];

  const counterEntries = await db
    .select({
      id: bankEntries.id,
      accountId: bankEntries.accountId,
      creditCardId: bankEntries.creditCardId,
      amountCents: bankEntries.amountCents,
      direction: bankEntries.direction,
      effectiveDate: bankEntries.effectiveDate,
      descriptionRaw: bankEntries.descriptionRaw,
    })
    .from(bankEntries)
    .where(
      and(
        eq(bankEntries.userId, userId),
        ne(bankEntries.id, entry.id),
        eq(bankEntries.status, "pending"),
        eq(bankEntries.amountCents, entry.amountCents),
        between(bankEntries.effectiveDate, shift(d, -6), shift(d, 6)),
      ),
    );

  const recentCardPurchases =
    entry.direction === "in" && entry.creditCardId
      ? await db
          .select({
            id: transactions.id,
            amountCents: transactions.amountCents,
            date: transactions.date,
            description: transactions.description,
          })
          .from(transactions)
          .where(
            and(
              eq(transactions.userId, userId),
              eq(transactions.creditCardId, entry.creditCardId),
              eq(transactions.type, "expense"),
              eq(transactions.amountCents, entry.amountCents),
              between(transactions.date, shift(d, -35), shift(d, 1)),
            ),
          )
      : [];

  return {
    invoices,
    manualPayments,
    counterEntries: counterEntries.map((c) => ({ ...c, direction: c.direction as "in" | "out" })),
    recentCardPurchases,
    hasLinkCandidate,
  };
}
