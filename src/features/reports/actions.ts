"use server";

import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getUserSettings } from "@/features/settings/queries";
import { createClient } from "@/lib/supabase/server";
import { bucketDateExpr } from "./queries";

export type CategoryReportTransaction = {
  id: string;
  date: string; // YYYY-MM-DD
  description: string;
  amountCents: number;
  type: "income" | "expense";
  accountName: string | null;
  cardName: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
};

type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

type Input = {
  // null when fetching transactions tagged with no category at all.
  categoryId: string | null;
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  type: "income" | "expense";
  // Optional account/card scope (mirrors the report-level filter).
  accountId?: string | null;
  cardId?: string | null;
};

export async function loadCategoryReportTransactionsAction(
  input: Input,
): Promise<ActionResult<CategoryReportTransaction[]>> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Não autenticado" };

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.from) || !/^\d{4}-\d{2}-\d{2}$/.test(input.to)) {
    return { ok: false, error: "Período inválido" };
  }
  if (input.type !== "income" && input.type !== "expense") {
    return { ok: false, error: "Tipo inválido" };
  }

  const settings = await getUserSettings(user.id);
  const netMode = settings.reimbursementViewMode === "net";
  const bucket = bucketDateExpr(settings.creditCardReportMode);

  const deduction = netMode
    ? input.type === "expense"
      ? sql`- COALESCE((SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
              WHERE ra.expense_transaction_id = s.transaction_id
                AND ra.category_id IS NOT DISTINCT FROM s.category_id
                AND ra.user_id = ${user.id}), 0)`
      : sql`- COALESCE((SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
              WHERE ra.reimbursement_transaction_id = s.transaction_id
                AND ra.user_id = ${user.id}), 0)`
    : sql``;

  const categoryClause =
    input.categoryId === null
      ? sql`s.category_id IS NULL`
      : sql`s.category_id = ${input.categoryId}`;

  const filterClause = input.cardId
    ? sql`AND transactions.credit_card_id = ${input.cardId}`
    : input.accountId
      ? sql`AND transactions.account_id = ${input.accountId}`
      : sql``;

  const rows = await db.execute(sql`
    SELECT
      transactions.id,
      transactions.description,
      GREATEST(s.amount_cents ${deduction}, 0) AS amount_cents,
      transactions.type,
      transactions.date,
      transactions.installment_number,
      transactions.installment_total,
      accounts.name AS account_name,
      credit_cards.name AS card_name
    FROM transactions
    JOIN transaction_category_splits s ON s.transaction_id = transactions.id
    LEFT JOIN accounts ON accounts.id = transactions.account_id
    LEFT JOIN credit_cards ON credit_cards.id = transactions.credit_card_id
    LEFT JOIN credit_card_invoices ON credit_card_invoices.id = transactions.invoice_id
    WHERE transactions.user_id = ${user.id}
      AND transactions.is_paid = true
      AND transactions.type = ${input.type}
      AND ${categoryClause}
      AND ${bucket} BETWEEN ${input.from}::date AND ${input.to}::date
      ${filterClause}
    ORDER BY transactions.date DESC, transactions.created_at DESC
  `);

  return {
    ok: true,
    data: rows.map((r) => ({
      id: r.id as string,
      date: r.date as string,
      description: (r.description as string | null) ?? "",
      amountCents: Number(r.amount_cents),
      type: r.type as "income" | "expense",
      accountName: (r.account_name as string | null) ?? null,
      cardName: (r.card_name as string | null) ?? null,
      installmentNumber: (r.installment_number as number | null) ?? null,
      installmentTotal: (r.installment_total as number | null) ?? null,
    })),
  };
}
