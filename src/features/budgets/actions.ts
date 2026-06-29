"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { budgets } from "@/db/schema";
import { getUserSettings } from "@/features/settings/queries";
import { createClient } from "@/lib/supabase/server";
import { bucketExprInSubquery, lastDayOfMonth } from "./queries";
import {
  budgetCategoryTransactionsSchema,
  bulkUpsertBudgetsSchema,
  copyBudgetsSchema,
  upsertBudgetSchema,
  type BudgetCategoryTransactionsInput,
  type BulkUpsertBudgetsInput,
  type CopyBudgetsInput,
  type UpsertBudgetInput,
} from "./schemas";

type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

async function requireUserId(): Promise<string | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Não autenticado" };
  return user.id;
}

function revalidate() {
  revalidatePath("/orcamentos");
  revalidatePath("/");
}

export async function upsertBudgetAction(input: UpsertBudgetInput): Promise<ActionResult> {
  const parsed = upsertBudgetSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  await db
    .insert(budgets)
    .values({
      userId: uid,
      categoryId: parsed.data.categoryId,
      month: parsed.data.month,
      amountCents: parsed.data.amountCents,
    })
    .onConflictDoUpdate({
      target: [budgets.userId, budgets.categoryId, budgets.month],
      set: { amountCents: parsed.data.amountCents, updatedAt: new Date() },
    });

  revalidate();
  return { ok: true, data: undefined };
}

export async function deleteBudgetAction(id: string): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const result = await db
    .delete(budgets)
    .where(and(eq(budgets.id, id), eq(budgets.userId, uid)))
    .returning({ id: budgets.id });

  if (result.length === 0) return { ok: false, error: "Orçamento não encontrado" };

  revalidate();
  return { ok: true, data: undefined };
}

export async function bulkUpsertBudgetsAction(
  input: BulkUpsertBudgetsInput,
): Promise<ActionResult<{ saved: number; deleted: number }>> {
  const parsed = bulkUpsertBudgetsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const toUpsert = parsed.data.entries.filter((e) => e.amountCents > 0);
  const toDelete = parsed.data.entries.filter((e) => e.amountCents === 0);

  let saved = 0;
  let deleted = 0;

  if (toUpsert.length > 0) {
    const values = toUpsert.map((e) => ({
      userId: uid,
      categoryId: e.categoryId,
      month: parsed.data.month,
      amountCents: e.amountCents,
    }));
    const result = await db
      .insert(budgets)
      .values(values)
      .onConflictDoUpdate({
        target: [budgets.userId, budgets.categoryId, budgets.month],
        set: {
          amountCents: sql`EXCLUDED.amount_cents`,
          updatedAt: new Date(),
        },
      })
      .returning({ id: budgets.id });
    saved = result.length;
  }

  if (toDelete.length > 0) {
    const result = await db
      .delete(budgets)
      .where(
        and(
          eq(budgets.userId, uid),
          eq(budgets.month, parsed.data.month),
          inArray(
            budgets.categoryId,
            toDelete.map((e) => e.categoryId),
          ),
        ),
      )
      .returning({ id: budgets.id });
    deleted = result.length;
  }

  revalidate();
  return { ok: true, data: { saved, deleted } };
}

export type BudgetCategoryTransaction = {
  id: string;
  date: string; // YYYY-MM-DD
  description: string;
  amountCents: number; // the category split portion (net of reimbursement in net mode)
  categoryName: string | null; // the subcategory the split belongs to
  accountName: string | null;
  cardName: string | null;
  isPaid: boolean;
  installmentNumber: number | null;
  installmentTotal: number | null;
};

// Lists the individual transactions that make up a budget row's consumed value
// for the month. Mirrors the "spent" sub-query in loadBudgetsOverview exactly
// (same bucket, reimbursement netting and forecast inclusion) so the dialog
// total reconciles with the number shown on the row.
export async function loadBudgetCategoryTransactionsAction(
  input: BudgetCategoryTransactionsInput,
): Promise<ActionResult<BudgetCategoryTransaction[]>> {
  const parsed = budgetCategoryTransactionsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const { categoryId, month, includeChildren } = parsed.data;
  const monthEnd = lastDayOfMonth(month);

  const settings = await getUserSettings(uid);
  const bucketSQL = bucketExprInSubquery(settings.creditCardReportMode);

  // Net mode subtracts reimbursement allocations matched to the same split
  // category, then floors at zero — identical to loadBudgetsOverview.
  const deduction =
    settings.reimbursementViewMode === "net"
      ? sql`- COALESCE((SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
          WHERE ra.expense_transaction_id = s.transaction_id
            AND ra.category_id IS NOT DISTINCT FROM s.category_id
            AND ra.user_id = ${uid}), 0)`
      : sql``;

  // Forecast on → count paid + unpaid (matches "Incluir previsões"); off → paid only.
  const paidClause = settings.showBudgetForecasts ? sql`TRUE` : sql`t.is_paid = true`;

  // Parent/group rows aggregate their subcategories; leaf rows match exactly.
  const categoryClause = includeChildren
    ? sql`(tc.id = ${categoryId} OR tc.parent_id = ${categoryId})`
    : sql`tc.id = ${categoryId}`;

  const rows = await db.execute(sql`
    SELECT
      t.id,
      t.description,
      t.date,
      t.is_paid,
      t.installment_number,
      t.installment_total,
      GREATEST(s.amount_cents ${deduction}, 0) AS amount_cents,
      tc.name AS category_name,
      accounts.name AS account_name,
      credit_cards.name AS card_name
    FROM transactions t
    JOIN transaction_category_splits s ON s.transaction_id = t.id
    LEFT JOIN categories tc ON tc.id = s.category_id
    LEFT JOIN credit_card_invoices ci ON ci.id = t.invoice_id
    LEFT JOIN accounts ON accounts.id = t.account_id
    LEFT JOIN credit_cards ON credit_cards.id = t.credit_card_id
    WHERE t.user_id = ${uid}
      AND t.type = 'expense'
      AND ${paidClause}
      AND ${categoryClause}
      AND ${bucketSQL} BETWEEN ${month}::date AND ${monthEnd}::date
    ORDER BY t.date DESC, t.created_at DESC
  `);

  const data = rows
    .map((r) => ({
      id: r.id as string,
      date: r.date as string,
      description: (r.description as string | null) ?? "",
      amountCents: Number(r.amount_cents),
      categoryName: (r.category_name as string | null) ?? null,
      accountName: (r.account_name as string | null) ?? null,
      cardName: (r.card_name as string | null) ?? null,
      isPaid: Boolean(r.is_paid),
      installmentNumber: (r.installment_number as number | null) ?? null,
      installmentTotal: (r.installment_total as number | null) ?? null,
    }))
    // Drop splits fully offset by reimbursement (net mode) — they add nothing
    // to the consumed total and would render as 0,00.
    .filter((t) => t.amountCents > 0);

  return { ok: true, data };
}

export async function copyBudgetsFromMonthAction(
  input: CopyBudgetsInput,
): Promise<ActionResult<{ copied: number }>> {
  const parsed = copyBudgetsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  // Copy every budget from source month to target month. ON CONFLICT keeps
  // existing target-month budgets unchanged (so a user-created row isn't
  // overwritten by the copy).
  const result = await db.execute(sql`
    INSERT INTO budgets (user_id, category_id, month, amount_cents)
    SELECT user_id, category_id, ${parsed.data.toMonth}::date, amount_cents
    FROM budgets
    WHERE user_id = ${uid} AND month = ${parsed.data.fromMonth}::date
    ON CONFLICT (user_id, category_id, month) DO NOTHING
    RETURNING id
  `);

  revalidate();
  return { ok: true, data: { copied: result.length } };
}
