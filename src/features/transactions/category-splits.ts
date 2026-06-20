import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { transactionCategorySplits } from "@/db/schema";
import type { SplitInput } from "./split-amounts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function insertSplits(
  tx: Tx,
  userId: string,
  transactionId: string,
  splits: SplitInput[],
): Promise<void> {
  const rows = splits
    .filter((s) => s.amountCents > 0)
    .map((s) => ({
      userId,
      transactionId,
      categoryId: s.categoryId,
      amountCents: s.amountCents,
    }));
  if (rows.length > 0) await tx.insert(transactionCategorySplits).values(rows);
}

export async function replaceSplits(
  tx: Tx,
  userId: string,
  transactionId: string,
  splits: SplitInput[],
): Promise<void> {
  await tx
    .delete(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, userId),
        eq(transactionCategorySplits.transactionId, transactionId),
      ),
    );
  await insertSplits(tx, userId, transactionId, splits);
}

// Dual-write helper (Fase 1): mirror category_id on the transaction row.
export function primaryCategoryId(splits: SplitInput[]): string | null {
  return splits.length === 1 ? splits[0]!.categoryId : null;
}

export async function loadSplitsByTransactionIds(
  userId: string,
  ids: string[],
): Promise<Map<string, { categoryId: string | null; amountCents: number }[]>> {
  const out = new Map<string, { categoryId: string | null; amountCents: number }[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      transactionId: transactionCategorySplits.transactionId,
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, userId),
        inArray(transactionCategorySplits.transactionId, ids),
      ),
    );
  for (const r of rows) {
    const list = out.get(r.transactionId) ?? [];
    list.push({ categoryId: r.categoryId, amountCents: Number(r.amountCents) });
    out.set(r.transactionId, list);
  }
  return out;
}
