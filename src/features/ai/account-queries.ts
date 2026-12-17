import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  reimbursementAllocations,
  transactionCategorySplits,
  transactions,
} from "@/db/schema";

export type AccountTransaction = {
  id: string;
  type: string;
  accountId: string | null;
  creditCardId: string | null;
  description: string;
  /** valor bruto (sempre positivo) */
  amountCents: number;
  date: string;
  isPaid: boolean;
  installmentNumber: number | null;
  installmentOfId: string | null;
  recurrenceId: string | null;
  hasReimbursement: boolean;
  categories: { categoryId: string | null; amountCents: number }[];
};

/** Lançamento do usuário (conta ou cartão) com o que o domínio "conta" precisa checar. */
export async function loadAccountTransaction(
  userId: string,
  id: string,
): Promise<AccountTransaction | null> {
  const [row] = await db
    .select({
      id: transactions.id,
      type: transactions.type,
      accountId: transactions.accountId,
      creditCardId: transactions.creditCardId,
      description: transactions.description,
      amountCents: transactions.amountCents,
      date: transactions.date,
      isPaid: transactions.isPaid,
      installmentNumber: transactions.installmentNumber,
      installmentOfId: transactions.installmentOfId,
      recurrenceId: transactions.recurrenceId,
    })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
    .limit(1);
  if (!row) return null;

  const [links] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reimbursementAllocations)
    .where(
      and(
        eq(reimbursementAllocations.userId, userId),
        or(
          eq(reimbursementAllocations.reimbursementTransactionId, id),
          eq(reimbursementAllocations.expenseTransactionId, id),
        ),
      ),
    );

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
    ...row,
    amountCents: Number(row.amountCents),
    hasReimbursement: (links?.n ?? 0) > 0,
    categories: splits.map((s) => ({
      categoryId: s.categoryId,
      amountCents: Number(s.amountCents),
    })),
  };
}

/** Das contas pedidas, só as que são do usuário: id → nome. */
export async function ownedAccounts(userId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), inArray(accounts.id, ids)));
  return new Map(rows.map((r) => [r.id, r.name]));
}
