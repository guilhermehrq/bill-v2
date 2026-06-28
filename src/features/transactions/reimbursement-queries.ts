import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { CreditCardReportMode } from "@/features/settings/queries";

// Sum of reimbursement allocations falling in [from,to], split by the side that
// owns the period: expense allocations bucket by the EXPENSE (respecting the
// credit-card report mode); income reductions bucket by the REIMBURSEMENT income
// (an account inflow, so plain date). Used to net period income/expense totals.
export async function periodReimbursementDeductions(
  userId: string,
  from: string,
  to: string,
  mode: CreditCardReportMode,
  filter: { accountId?: string | null; cardId?: string | null } = {},
): Promise<{ expCents: number; incCents: number }> {
  const expenseBucket =
    mode === "installment_date"
      ? sql`et.date`
      : mode === "purchase_date"
        ? sql`COALESCE(et.purchase_date, et.date)`
        : sql`CASE WHEN et.credit_card_id IS NOT NULL AND ei.reference_month IS NOT NULL
                THEN ei.reference_month ELSE et.date END`;
  // Scope each side to the selected account/card. The expense (et) and the
  // reimbursement income (rt) are filtered independently; a card scope naturally
  // zeroes the income side (reimbursement income lands on an account, not a card).
  const expFilter = filter.cardId
    ? sql`AND et.credit_card_id = ${filter.cardId}`
    : filter.accountId
      ? sql`AND et.account_id = ${filter.accountId}`
      : sql``;
  const incFilter = filter.cardId
    ? sql`AND rt.credit_card_id = ${filter.cardId}`
    : filter.accountId
      ? sql`AND rt.account_id = ${filter.accountId}`
      : sql``;
  const [row] = (await db.execute(sql`
    SELECT
      COALESCE(SUM(CASE WHEN et.is_paid AND et.type = 'expense'
        AND ${expenseBucket} BETWEEN ${from}::date AND ${to}::date ${expFilter} THEN ra.amount_cents ELSE 0 END), 0)::bigint AS exp,
      COALESCE(SUM(CASE WHEN rt.is_paid AND rt.type = 'income'
        AND rt.date BETWEEN ${from}::date AND ${to}::date ${incFilter} THEN ra.amount_cents ELSE 0 END), 0)::bigint AS inc
    FROM reimbursement_allocations ra
    JOIN transactions et ON et.id = ra.expense_transaction_id
    JOIN transactions rt ON rt.id = ra.reimbursement_transaction_id
    LEFT JOIN credit_card_invoices ei ON ei.id = et.invoice_id
    WHERE ra.user_id = ${userId}
  `)) as unknown as [{ exp: number | string; inc: number | string }];
  return { expCents: Number(row?.exp ?? 0), incCents: Number(row?.inc ?? 0) };
}
