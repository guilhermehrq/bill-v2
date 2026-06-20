import "server-only";
import { and, desc, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  categories,
  creditCardInvoices,
  creditCards,
  transactions,
  transactionCategorySplits,
} from "@/db/schema";
import {
  getUserSettings,
  type CreditCardReportMode,
  type ReimbursementViewMode,
} from "@/features/settings/queries";
import { notInvoicePayment } from "@/features/transactions/invoice-payment";
import { periodReimbursementDeductions } from "@/features/transactions/reimbursement-queries";

export type MonthlyFlow = {
  month: string; // YYYY-MM-01
  incomeCents: number;
  expenseCents: number;
};

export type DashboardData = {
  totalBalanceCents: number;
  activeAccountCount: number;
  openInvoicesTotalCents: number;
  openInvoicesCount: number;
  currentMonth: {
    incomeCents: number;
    expenseCents: number;
    netCents: number;
  };
  previousMonth: {
    incomeCents: number;
    expenseCents: number;
    netCents: number;
  };
  cashflow: MonthlyFlow[]; // last 6 months including current
  expensesByCategory: Array<{
    categoryId: string | null;
    name: string;
    color: string | null;
    totalCents: number;
  }>;
  upcoming: Array<{
    id: string;
    date: string;
    description: string;
    amountCents: number;
    type: "income" | "expense" | "transfer";
    accountName: string | null;
    categoryName: string | null;
  }>;
};

export async function loadDashboard(
  userId: string,
  mode: CreditCardReportMode = "purchase_date",
): Promise<DashboardData> {
  const now = new Date();
  const currentMonthStart = toFirstOfMonth(now);
  const currentMonthEnd = toLastOfMonth(now);
  const previousMonthStart = toFirstOfMonth(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const previousMonthEnd = toLastOfMonth(new Date(now.getFullYear(), now.getMonth() - 1, 1));
  const sixMonthsAgo = toFirstOfMonth(new Date(now.getFullYear(), now.getMonth() - 5, 1));
  const today = toISODate(now);
  const sevenDaysAhead = toISODate(addDays(now, 7));

  const [balanceRow] = (await db
    .select({
      total: sql<number>`COALESCE(SUM(${accounts.initialBalanceCents}), 0)::bigint`,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        eq(accounts.archived, false),
        eq(accounts.includeInTotalBalance, true),
      ),
    )) as [{ total: number | string; count: number }];

  const [balanceDeltaRow] = (await db
    .select({
      delta: sql<number>`COALESCE(SUM(
        CASE
          WHEN ${transactions.type} = 'income'  THEN ${transactions.amountCents}
          WHEN ${transactions.type} = 'expense' THEN -${transactions.amountCents}
          WHEN ${transactions.type} = 'transfer' AND ${transactions.transferDirection} = 'in'  THEN ${transactions.amountCents}
          WHEN ${transactions.type} = 'transfer' AND ${transactions.transferDirection} = 'out' THEN -${transactions.amountCents}
          ELSE 0
        END
      ), 0)::bigint`,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(accounts.archived, false),
        eq(accounts.includeInTotalBalance, true),
        eq(transactions.isPaid, true),
        lte(transactions.date, today),
      ),
    )) as [{ delta: number | string }];

  const totalBalanceCents = Number(balanceRow?.total ?? 0) + Number(balanceDeltaRow?.delta ?? 0);
  const activeAccountCount = Number(balanceRow?.count ?? 0);

  // Open invoices total (current cycle + past unpaid). Excludes:
  //   - paid (paid_cents >= total_cents)
  //   - partial (any prior partial payment) — by convention the leftover is
  //     expected to roll into the next invoice, not counted again here
  //   - future cycles (reference_month after the card's current cycle, e.g.
  //     installment parcels already posted to next month)
  // Stored status is intentionally not used: it's not refreshed when a closing
  // date passes (no cron), so deriving from the numeric columns is the source
  // of truth.
  const [openInvoicesRow] = (await db
    .select({
      total: sql<number>`COALESCE(SUM(${creditCardInvoices.totalCents} - ${creditCardInvoices.paidCents}), 0)::bigint`,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(creditCardInvoices)
    .innerJoin(creditCards, eq(creditCardInvoices.creditCardId, creditCards.id))
    .where(
      and(
        eq(creditCardInvoices.userId, userId),
        sql`${creditCardInvoices.totalCents} > ${creditCardInvoices.paidCents}`,
        sql`${creditCardInvoices.paidCents} = 0`,
        sql`${creditCardInvoices.referenceMonth} <= (
          CASE
            WHEN EXTRACT(DAY FROM CURRENT_DATE)::smallint <= ${creditCards.closingDay}
              THEN date_trunc('month', CURRENT_DATE)::date
            ELSE (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month')::date
          END
        )`,
      ),
    )) as [{ total: number | string; count: number }];

  const openInvoicesTotalCents = Number(openInvoicesRow?.total ?? 0);
  const openInvoicesCount = Number(openInvoicesRow?.count ?? 0);

  const { reimbursementViewMode } = await getUserSettings(userId);

  const [currentMonth, previousMonth] = await Promise.all([
    loadMonthTotals(userId, currentMonthStart, currentMonthEnd, mode, reimbursementViewMode),
    loadMonthTotals(userId, previousMonthStart, previousMonthEnd, mode, reimbursementViewMode),
  ]);

  const bucketExpr = bucketDateExpr(mode);
  const cashflowRows = await db
    .select({
      month: sql<string>`to_char(date_trunc('month', ${bucketExpr}), 'YYYY-MM-DD')`,
      income: sql<number>`SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactions.amountCents} ELSE 0 END)::bigint`,
      expense: sql<number>`SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactions.amountCents} ELSE 0 END)::bigint`,
    })
    .from(transactions)
    .leftJoin(creditCardInvoices, eq(transactions.invoiceId, creditCardInvoices.id))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.isPaid, true),
        notInvoicePayment(),
        gte(bucketExpr, sql`${sixMonthsAgo}::date`),
        lte(bucketExpr, sql`${currentMonthEnd}::date`),
      ),
    )
    .groupBy(sql`date_trunc('month', ${bucketExpr})`)
    .orderBy(sql`date_trunc('month', ${bucketExpr})`);

  const cashflowByMonth = new Map(
    cashflowRows.map((r) => [
      r.month,
      { incomeCents: Number(r.income), expenseCents: Number(r.expense) },
    ]),
  );
  const cashflow: MonthlyFlow[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = toISODate(d);
    const entry = cashflowByMonth.get(key) ?? { incomeCents: 0, expenseCents: 0 };
    cashflow.push({ month: key, ...entry });
  }

  const categoryBucket = bucketDateExpr(mode);
  const catDeduction =
    reimbursementViewMode === "net"
      ? sql`- COALESCE((SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
            WHERE ra.expense_transaction_id = ${transactionCategorySplits.transactionId}
              AND ra.category_id IS NOT DISTINCT FROM ${transactionCategorySplits.categoryId}
              AND ra.user_id = ${userId}), 0)`
      : sql``;
  const categoryRows = await db
    .select({
      categoryId: categories.id,
      name: categories.name,
      color: categories.color,
      total: sql<number>`SUM(GREATEST(${transactionCategorySplits.amountCents} ${catDeduction}, 0))::bigint`,
    })
    .from(transactions)
    .innerJoin(
      transactionCategorySplits,
      eq(transactionCategorySplits.transactionId, transactions.id),
    )
    .leftJoin(categories, eq(transactionCategorySplits.categoryId, categories.id))
    .leftJoin(creditCardInvoices, eq(transactions.invoiceId, creditCardInvoices.id))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.type, "expense"),
        eq(transactions.isPaid, true),
        notInvoicePayment(),
        gte(categoryBucket, sql`${currentMonthStart}::date`),
        lte(categoryBucket, sql`${currentMonthEnd}::date`),
      ),
    )
    .groupBy(categories.id)
    .orderBy(sql`SUM(GREATEST(${transactionCategorySplits.amountCents} ${catDeduction}, 0)) DESC`)
    .limit(8);

  const upcomingRows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      description: transactions.description,
      amountCents: transactions.amountCents,
      type: transactions.type,
      accountName: accounts.name,
      categoryName: categories.name,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.isPaid, false),
        gte(transactions.date, today),
        lte(transactions.date, sevenDaysAhead),
      ),
    )
    .orderBy(transactions.date)
    .limit(5);

  return {
    totalBalanceCents,
    activeAccountCount,
    openInvoicesTotalCents,
    openInvoicesCount,
    currentMonth,
    previousMonth,
    cashflow,
    expensesByCategory: categoryRows.map((r) => ({
      categoryId: r.categoryId,
      name: r.name ?? "Sem categoria",
      color: r.color,
      totalCents: Number(r.total),
    })),
    upcoming: upcomingRows.map((r) => ({
      id: r.id,
      date: r.date,
      description: r.description,
      amountCents: Number(r.amountCents),
      type: r.type,
      accountName: r.accountName,
      categoryName: r.categoryName,
    })),
  };
}

async function loadMonthTotals(
  userId: string,
  from: string,
  to: string,
  mode: CreditCardReportMode,
  reimbursementMode: ReimbursementViewMode,
): Promise<{ incomeCents: number; expenseCents: number; netCents: number }> {
  const bucket = bucketDateExpr(mode);

  const [row] = (await db
    .select({
      income: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
      expense: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
    })
    .from(transactions)
    .leftJoin(creditCardInvoices, eq(transactions.invoiceId, creditCardInvoices.id))
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.isPaid, true),
        notInvoicePayment(),
        gte(bucket, sql`${from}::date`),
        lte(bucket, sql`${to}::date`),
      ),
    )) as [{ income: number | string; expense: number | string }];

  const incomeCents = Number(row?.income ?? 0);
  const expenseCents = Number(row?.expense ?? 0);

  if (reimbursementMode === "net") {
    const { expCents, incCents } = await periodReimbursementDeductions(userId, from, to, mode);
    const ni = Math.max(0, incomeCents - incCents);
    const ne = Math.max(0, expenseCents - expCents);
    return { incomeCents: ni, expenseCents: ne, netCents: ni - ne };
  }
  return { incomeCents, expenseCents, netCents: incomeCents - expenseCents };
}

// Returns the SQL expression to use as the "when this transaction counts" date
// based on the report mode. Account transactions always use transactions.date;
// card transactions differ by mode:
//  - installment_date: each parcel counts on its own date
//  - purchase_date:    all parcels count on the original purchase date
//  - invoice_date:     counts on credit_card_invoices.reference_month
function bucketDateExpr(mode: CreditCardReportMode): SQL<Date> {
  switch (mode) {
    case "installment_date":
      return sql<Date>`${transactions.date}`;
    case "purchase_date":
      return sql<Date>`COALESCE(${transactions.purchaseDate}, ${transactions.date})`;
    case "invoice_date":
      return sql<Date>`CASE
        WHEN ${transactions.creditCardId} IS NOT NULL AND ${creditCardInvoices.referenceMonth} IS NOT NULL
          THEN ${creditCardInvoices.referenceMonth}
        ELSE ${transactions.date}
      END`;
  }
}

function toFirstOfMonth(d: Date): string {
  return toISODate(new Date(d.getFullYear(), d.getMonth(), 1));
}

function toLastOfMonth(d: Date): string {
  return toISODate(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + days);
  return copy;
}

// Unused re-export guard for desc (kept for future cursor-based pagination use).
void desc;
