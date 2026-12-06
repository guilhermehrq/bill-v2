import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { creditCardInvoices, transactionCategorySplits, transactions } from "@/db/schema";

export type CurrentTransaction = {
  id: string;
  type: string;
  description: string;
  /** valor bruto (sempre positivo) */
  amountCents: number;
  date: string;
  invoiceId: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  /** parcelas-filhas que seriam apagadas em cascata */
  childCount: number;
  categories: { categoryId: string | null; amountCents: number }[];
};

/** Estado atual do lançamento (somente do usuário), para revalidar antes de aplicar. */
export async function loadCurrentTransaction(
  userId: string,
  id: string,
): Promise<CurrentTransaction | null> {
  const [row] = await db
    .select({
      id: transactions.id,
      type: transactions.type,
      description: transactions.description,
      amountCents: transactions.amountCents,
      date: transactions.date,
      invoiceId: transactions.invoiceId,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
    })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
    .limit(1);
  if (!row) return null;

  const [children] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.installmentOfId, id)));

  const splits = await db
    .select({
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.transactionId, id),
        eq(transactionCategorySplits.userId, userId),
      ),
    );

  return {
    id: row.id,
    type: row.type,
    description: row.description,
    amountCents: Number(row.amountCents),
    date: row.date,
    invoiceId: row.invoiceId,
    installmentNumber: row.installmentNumber,
    installmentTotal: row.installmentTotal,
    childCount: children?.n ?? 0,
    categories: splits.map((s) => ({
      categoryId: s.categoryId,
      amountCents: Number(s.amountCents),
    })),
  };
}

/** Cartão dono da fatura (somente do usuário). */
export async function loadInvoiceCard(
  userId: string,
  invoiceId: string,
): Promise<{ creditCardId: string } | null> {
  const [row] = await db
    .select({ creditCardId: creditCardInvoices.creditCardId })
    .from(creditCardInvoices)
    .where(and(eq(creditCardInvoices.id, invoiceId), eq(creditCardInvoices.userId, userId)))
    .limit(1);
  return row ?? null;
}
