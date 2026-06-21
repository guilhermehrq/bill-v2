// src/features/transactions/allocation-writes.ts
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { db } from "@/db";
import { reimbursementAllocations, transactionCategorySplits } from "@/db/schema";
import type { CategoryAmount } from "./reimbursements";
import type { AllocationItem } from "./schemas";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type AllocationRow = {
  reimbursementTransactionId: string;
  expenseTransactionId: string;
  categoryId: string | null;
  amountCents: number;
};

export async function loadExpenseSplitsByIds(
  tx: Tx,
  userId: string,
  expenseIds: string[],
): Promise<Record<string, CategoryAmount[]>> {
  if (expenseIds.length === 0) return {};
  const rows = await tx
    .select({
      transactionId: transactionCategorySplits.transactionId,
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, userId),
        inArray(transactionCategorySplits.transactionId, expenseIds),
      ),
    );
  const out: Record<string, CategoryAmount[]> = {};
  for (const r of rows) {
    (out[r.transactionId] ??= []).push({ categoryId: r.categoryId, amountCents: r.amountCents });
  }
  return out;
}

export async function replaceAllocationsForReimbursement(
  tx: Tx,
  userId: string,
  reimbursementId: string,
  allocations: AllocationItem[],
): Promise<void> {
  await tx
    .delete(reimbursementAllocations)
    .where(
      and(
        eq(reimbursementAllocations.userId, userId),
        eq(reimbursementAllocations.reimbursementTransactionId, reimbursementId),
      ),
    );
  const rows = allocations
    .filter((a) => a.amountCents > 0)
    .map((a) => ({
      userId,
      reimbursementTransactionId: reimbursementId,
      expenseTransactionId: a.expenseTransactionId,
      categoryId: a.categoryId,
      amountCents: a.amountCents,
    }));
  if (rows.length > 0) await tx.insert(reimbursementAllocations).values(rows);
}

export type ExpenseLinkInput = {
  reimbursementTransactionId: string;
  categoryId: string | null;
  amountCents: number;
};

// Replaces all allocations belonging to ONE expense (used when editing
// reimbursements from the expense side). Symmetric to
// replaceAllocationsForReimbursement, but scoped by expense_transaction_id so it
// never touches a reimbursement's links to other expenses.
export async function replaceAllocationsForExpense(
  tx: Tx,
  userId: string,
  expenseId: string,
  links: ExpenseLinkInput[],
): Promise<void> {
  await tx
    .delete(reimbursementAllocations)
    .where(
      and(
        eq(reimbursementAllocations.userId, userId),
        eq(reimbursementAllocations.expenseTransactionId, expenseId),
      ),
    );
  const rows = links
    .filter((l) => l.amountCents > 0)
    .map((l) => ({
      userId,
      reimbursementTransactionId: l.reimbursementTransactionId,
      expenseTransactionId: expenseId,
      categoryId: l.categoryId,
      amountCents: l.amountCents,
    }));
  if (rows.length > 0) await tx.insert(reimbursementAllocations).values(rows);
}

export async function loadAllocationsForTransactions(
  tx: Tx,
  userId: string,
  txIds: string[],
): Promise<AllocationRow[]> {
  if (txIds.length === 0) return [];
  const rows = await tx
    .select({
      reimbursementTransactionId: reimbursementAllocations.reimbursementTransactionId,
      expenseTransactionId: reimbursementAllocations.expenseTransactionId,
      categoryId: reimbursementAllocations.categoryId,
      amountCents: reimbursementAllocations.amountCents,
    })
    .from(reimbursementAllocations)
    .where(and(eq(reimbursementAllocations.userId, userId)));
  return rows.filter(
    (r) => txIds.includes(r.reimbursementTransactionId) || txIds.includes(r.expenseTransactionId),
  );
}
