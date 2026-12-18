import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bankConnections,
  bankEntries,
  categories,
  creditCardInvoices,
  creditCards,
  importMappings,
  transactionCategorySplits,
  transactions,
  type BankEntryRow,
} from "@/db/schema";
import { getOrCreateInvoiceId } from "@/features/cards/invoice-ensure";
import { insertInstallmentRow } from "@/features/ai/installment-row";
import {
  createInstallmentsForUser,
  createTransactionForUser,
  deleteTransactionForUser,
  updateTransactionForUser,
} from "@/features/transactions/core";
import type { InvoiceInfo, ResolveDeps, ResolveStore, TxRow } from "./context";

async function invoicesWhere(
  where: ReturnType<typeof and>,
  limit?: number,
): Promise<InvoiceInfo[]> {
  const rows = await db
    .select({
      id: creditCardInvoices.id,
      cardId: creditCardInvoices.creditCardId,
      referenceMonth: creditCardInvoices.referenceMonth,
      totalCents: creditCardInvoices.totalCents,
      paidCents: creditCardInvoices.paidCents,
      closingDay: creditCards.closingDay,
    })
    .from(creditCardInvoices)
    .innerJoin(creditCards, eq(creditCardInvoices.creditCardId, creditCards.id))
    .where(where)
    .orderBy(asc(creditCardInvoices.referenceMonth))
    .limit(limit ?? 500);
  return rows.map((r) => ({
    id: r.id,
    cardId: r.cardId,
    referenceMonth: r.referenceMonth,
    totalCents: Number(r.totalCents),
    paidCents: Number(r.paidCents),
    closingDay: r.closingDay,
  }));
}

async function invoiceWhere(where: ReturnType<typeof and>): Promise<InvoiceInfo | null> {
  return (await invoicesWhere(where, 1))[0] ?? null;
}

// Toda leitura e escrita leva o userId: a identidade vem da sessão, nunca do cliente.
export function createDbResolveStore(): ResolveStore {
  return {
    async claimEntry(userId, entryId, from) {
      const [row] = await db
        .update(bankEntries)
        .set({ status: "resolving", updatedAt: new Date() })
        .where(
          and(
            eq(bankEntries.id, entryId),
            eq(bankEntries.userId, userId),
            eq(bankEntries.status, from),
          ),
        )
        .returning();
      return row ?? null;
    },
    async releaseEntry(userId, entryId, to) {
      await db
        .update(bankEntries)
        .set({ status: to, updatedAt: new Date() })
        .where(
          and(
            eq(bankEntries.id, entryId),
            eq(bankEntries.userId, userId),
            eq(bankEntries.status, "resolving"),
          ),
        );
    },
    async getEntry(userId, entryId) {
      const [row] = await db
        .select()
        .from(bankEntries)
        .where(and(eq(bankEntries.id, entryId), eq(bankEntries.userId, userId)))
        .limit(1);
      return row ?? null;
    },
    async updateEntry(userId, entryId, patch: Partial<BankEntryRow>) {
      await db
        .update(bankEntries)
        .set({ ...patch, updatedAt: new Date() })
        .where(and(eq(bankEntries.id, entryId), eq(bankEntries.userId, userId)));
    },
    async getCutoff(userId, entry) {
      if (!entry.mappingId) return null;
      const [m] = await db
        .select({ cutoff: importMappings.cutoffDate })
        .from(importMappings)
        .where(and(eq(importMappings.id, entry.mappingId), eq(importMappings.userId, userId)))
        .limit(1);
      return m?.cutoff ?? null;
    },
    async getImportId(userId, connectionId) {
      const [c] = await db
        .select({ id: bankConnections.lastSyncImportId })
        .from(bankConnections)
        .where(and(eq(bankConnections.id, connectionId), eq(bankConnections.userId, userId)))
        .limit(1);
      return c?.id ?? null;
    },
    async getTransaction(userId, transactionId): Promise<TxRow | null> {
      const [r] = await db
        .select({
          id: transactions.id,
          type: transactions.type,
          date: transactions.date,
          amountCents: transactions.amountCents,
          accountId: transactions.accountId,
          creditCardId: transactions.creditCardId,
          invoiceId: transactions.invoiceId,
          sourceExternalId: transactions.sourceExternalId,
          isPaid: transactions.isPaid,
          installmentNumber: transactions.installmentNumber,
          installmentTotal: transactions.installmentTotal,
          transferPairId: transactions.transferPairId,
          transferDirection: transactions.transferDirection,
        })
        .from(transactions)
        .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
        .limit(1);
      return r ? { ...r, amountCents: Number(r.amountCents) } : null;
    },
    async countSplits(userId, transactionId) {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(transactionCategorySplits)
        .where(
          and(
            eq(transactionCategorySplits.userId, userId),
            eq(transactionCategorySplits.transactionId, transactionId),
          ),
        );
      return r?.n ?? 0;
    },
    async getCard(userId, cardId) {
      const [c] = await db
        .select({ closingDay: creditCards.closingDay, dueDay: creditCards.dueDay })
        .from(creditCards)
        .where(and(eq(creditCards.id, cardId), eq(creditCards.userId, userId)))
        .limit(1);
      return c ?? null;
    },
    getInvoiceById(userId, invoiceId) {
      return invoiceWhere(
        and(eq(creditCardInvoices.id, invoiceId), eq(creditCardInvoices.userId, userId)),
      );
    },
    listOpenInvoices(userId, cardId) {
      return invoicesWhere(
        and(
          eq(creditCardInvoices.userId, userId),
          eq(creditCardInvoices.creditCardId, cardId),
          sql`(${creditCardInvoices.totalCents} = 0 OR ${creditCardInvoices.paidCents} < ${creditCardInvoices.totalCents})`,
        ),
      );
    },
    async getCategories(userId, ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select({ id: categories.id, type: categories.type })
        .from(categories)
        .where(and(eq(categories.userId, userId), inArray(categories.id, ids)));
      return rows as { id: string; type: "income" | "expense" }[];
    },
    findInvoice(userId, cardId, referenceMonth) {
      return invoiceWhere(
        and(
          eq(creditCardInvoices.userId, userId),
          eq(creditCardInvoices.creditCardId, cardId),
          eq(creditCardInvoices.referenceMonth, referenceMonth),
        ),
      );
    },
  };
}

export function createResolveDeps(): ResolveDeps {
  return {
    store: createDbResolveStore(),
    updateTransaction: updateTransactionForUser,
    deleteTransaction: deleteTransactionForUser,
    createTransaction: createTransactionForUser,
    createInstallments: createInstallmentsForUser,
    insertInstallmentRow,
    async setPurchaseDate(userId, transactionId, purchaseDate) {
      await db
        .update(transactions)
        .set({ purchaseDate, updatedAt: new Date() })
        .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)));
    },
    ensureInvoice: getOrCreateInvoiceId,
  };
}
