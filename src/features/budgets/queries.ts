import "server-only";
import { and, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { budgets, categories } from "@/db/schema";
import { getUserSettings, type CreditCardReportMode } from "@/features/settings/queries";
import {
  computeProjection,
  medianOrNull,
  type ProjectionConfidence,
  type ProjectionResult,
} from "./projection";

// How many prior closed months feed the historical variable-spend median.
const HISTORY_LOOKBACK_MONTHS = 6;

export type BudgetRow = {
  id: string;
  categoryId: string;
  categoryName: string;
  categoryColor: string | null;
  categoryIcon: string | null;
  parentCategoryId: string | null; // null when this row is itself a top-level category
  parentName: string | null;
  amountCents: number;
  spentCents: number;
  forecastCents: number; // unpaid expenses, included in spentCents only when forecasts are on
  pctUsed: number;
  // Projected month-end spend (paid + scheduled + estimated variable). Does not
  // depend on the "include forecasts" toggle. See ./projection for the model.
  projectedCents: number;
  willOverrun: boolean;
  projectedOverCents: number;
  projectionConfidence: ProjectionConfidence;
};

// One group per top-level expense category that has any budget (own or in a child).
// Used by the view to render a parent row with its budgeted children indented
// below, and to compute non-double-counted totals.
export type BudgetGroup = {
  parentCategoryId: string;
  parentCategoryName: string;
  parentCategoryColor: string | null;
  parentCategoryIcon: string | null;
  parentRow: BudgetRow | null; // present if user explicitly budgeted the parent
  children: BudgetRow[];
  // Effective totals for the group (parent + children, no double count).
  budgetedCents: number;
  spentCents: number;
  forecastCents: number;
  pctUsed: number;
  projectedCents: number;
  willOverrun: boolean;
  projectedOverCents: number;
  projectionConfidence: ProjectionConfidence;
};

export type BudgetsOverview = {
  month: string; // YYYY-MM-01
  budgets: BudgetRow[];
  groups: BudgetGroup[];
  unbudgetedCategoryIds: string[];
  unbudgetedCategoryNames: string[];
  totalBudgetedCents: number;
  totalSpentCents: number;
  totalForecastCents: number;
  daysElapsed: number;
  daysInMonth: number;
  includeForecasts: boolean;
};

export async function loadBudgetsOverview(
  userId: string,
  month: string, // YYYY-MM-01
  mode: CreditCardReportMode = "purchase_date",
  options: { includeForecasts?: boolean } = {},
): Promise<BudgetsOverview> {
  const monthStart = month;
  const monthEnd = lastDayOfMonth(month);
  const includeForecasts = options.includeForecasts ?? false;

  // Select a single date-bucket expression per mode.
  // The sub-query below filters by this bucket against the budget's month.
  const bucketSQL = bucketExprInSubquery(mode);

  const { reimbursementViewMode } = await getUserSettings(userId);
  const deduction =
    reimbursementViewMode === "net"
      ? sql`- COALESCE((SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
          WHERE ra.expense_transaction_id = s.transaction_id
            AND ra.category_id IS NOT DISTINCT FROM s.category_id
            AND ra.user_id = ${userId}), 0)`
      : sql``;

  // A transaction is "committed" (fixed) when it's part of a recurrence or a
  // multi-installment purchase — its future is known, so the projection takes
  // it at face value instead of estimating it. Everything else is "variable".
  const committedSQL = sql`(t.recurrence_id IS NOT NULL OR (t.installment_total IS NOT NULL AND t.installment_total > 1))`;

  // Single LATERAL per budget row computes all four buckets at once
  // (paid/unpaid × committed/variable), reusing one deduction eval per split.
  const rows = await db.execute(sql`
    SELECT
      b.id,
      b.category_id,
      c.name AS category_name,
      c.color AS category_color,
      c.icon AS category_icon,
      c.parent_id AS parent_category_id,
      p.name AS parent_name,
      b.amount_cents::bigint AS amount_cents,
      COALESCE(agg.paid_committed, 0)::bigint AS paid_committed,
      COALESCE(agg.paid_variable, 0)::bigint AS paid_variable,
      COALESCE(agg.unpaid_committed, 0)::bigint AS unpaid_committed,
      COALESCE(agg.unpaid_variable, 0)::bigint AS unpaid_variable
    FROM budgets b
    INNER JOIN categories c ON c.id = b.category_id
    LEFT JOIN categories p ON p.id = c.parent_id
    LEFT JOIN LATERAL (
      SELECT
        SUM(x.amt) FILTER (WHERE t.is_paid AND x.committed) AS paid_committed,
        SUM(x.amt) FILTER (WHERE t.is_paid AND NOT x.committed) AS paid_variable,
        SUM(x.amt) FILTER (WHERE NOT t.is_paid AND x.committed) AS unpaid_committed,
        SUM(x.amt) FILTER (WHERE NOT t.is_paid AND NOT x.committed) AS unpaid_variable
      FROM transactions t
      JOIN transaction_category_splits s ON s.transaction_id = t.id
      LEFT JOIN categories tc ON tc.id = s.category_id
      LEFT JOIN credit_card_invoices ci ON ci.id = t.invoice_id
      CROSS JOIN LATERAL (
        SELECT GREATEST(s.amount_cents ${deduction}, 0) AS amt, ${committedSQL} AS committed
      ) x
      WHERE t.user_id = ${userId}
        AND t.type = 'expense'
        AND (tc.id = b.category_id OR tc.parent_id = b.category_id)
        AND ${bucketSQL} BETWEEN ${monthStart}::date AND ${monthEnd}::date
    ) agg ON true
    WHERE b.user_id = ${userId} AND b.month = ${monthStart}::date
    ORDER BY c.name
  `);

  // Historical median of *variable* monthly spend per budgeted category, over
  // the prior closed months, used to anchor the variable projection. Grouped
  // by (category, month); median is taken in JS (robust to lumpy months).
  const historyFrom = addMonthsToKey(monthStart, -HISTORY_LOOKBACK_MONTHS);
  const historyRows = await db.execute(sql`
    SELECT
      b.category_id,
      to_char(date_trunc('month', ${bucketSQL}), 'YYYY-MM-DD') AS bucket_month,
      SUM(GREATEST(s.amount_cents ${deduction}, 0))::bigint AS total
    FROM budgets b
    INNER JOIN categories c ON c.id = b.category_id
    JOIN transaction_category_splits s ON TRUE
    JOIN transactions t ON t.id = s.transaction_id
    LEFT JOIN categories tc ON tc.id = s.category_id
    LEFT JOIN credit_card_invoices ci ON ci.id = t.invoice_id
    WHERE b.user_id = ${userId} AND b.month = ${monthStart}::date
      AND t.user_id = ${userId}
      AND t.type = 'expense'
      AND t.is_paid = true
      AND NOT ${committedSQL}
      AND (tc.id = b.category_id OR tc.parent_id = b.category_id)
      AND ${bucketSQL} >= ${historyFrom}::date
      AND ${bucketSQL} < ${monthStart}::date
    GROUP BY b.category_id, date_trunc('month', ${bucketSQL})
  `);

  // categoryId -> list of monthly variable totals (one entry per month present).
  const historyByCategory = new Map<string, number[]>();
  for (const r of historyRows) {
    const key = r.category_id as string;
    const list = historyByCategory.get(key) ?? [];
    list.push(Number(r.total));
    historyByCategory.set(key, list);
  }

  const now = new Date();
  const monthYear = Number(monthStart.slice(0, 4));
  const monthNum = Number(monthStart.slice(5, 7));
  const daysInMonth = new Date(monthYear, monthNum, 0).getDate();
  const isCurrentMonth = now.getFullYear() === monthYear && now.getMonth() + 1 === monthNum;
  const daysElapsed = isCurrentMonth ? now.getDate() : daysInMonth;

  // Projection for a single set of buckets + this category's history window.
  function projectFor(
    categoryId: string,
    budgetCents: number,
    paidCommitted: number,
    paidVariable: number,
    unpaidCommitted: number,
    unpaidVariable: number,
  ): ProjectionResult {
    const hist = historyByCategory.get(categoryId) ?? [];
    return computeProjection({
      budgetCents,
      paidCommittedCents: paidCommitted,
      paidVariableCents: paidVariable,
      unpaidCommittedCents: unpaidCommitted,
      unpaidVariableCents: unpaidVariable,
      histVariableCents: medianOrNull(hist),
      histMonthsSampled: hist.length,
      daysElapsed,
      daysInMonth,
    });
  }

  const budgetRows: BudgetRow[] = rows.map((r) => {
    const amount = Number(r.amount_cents);
    const paidCommitted = Number(r.paid_committed);
    const paidVariable = Number(r.paid_variable);
    const unpaidCommitted = Number(r.unpaid_committed);
    const unpaidVariable = Number(r.unpaid_variable);
    const spent = paidCommitted + paidVariable;
    const forecast = unpaidCommitted + unpaidVariable;
    const effectiveSpent = includeForecasts ? spent + forecast : spent;
    const categoryId = r.category_id as string;
    const projection = projectFor(
      categoryId,
      amount,
      paidCommitted,
      paidVariable,
      unpaidCommitted,
      unpaidVariable,
    );
    return {
      id: r.id as string,
      categoryId,
      categoryName: r.category_name as string,
      categoryColor: (r.category_color as string | null) ?? null,
      categoryIcon: (r.category_icon as string | null) ?? null,
      parentCategoryId: (r.parent_category_id as string | null) ?? null,
      parentName: (r.parent_name as string | null) ?? null,
      amountCents: amount,
      spentCents: effectiveSpent,
      forecastCents: forecast,
      pctUsed: amount > 0 ? (effectiveSpent / amount) * 100 : 0,
      projectedCents: projection.projectedCents,
      willOverrun: projection.willOverrun,
      projectedOverCents: projection.projectedOverCents,
      projectionConfidence: projection.confidence,
    };
  });

  // Group rows by their top-level parent so the view can render a hierarchy
  // and totals can avoid double-counting (a parent budget's spent already
  // includes its children's transactions, per the SQL above).
  const parentByCategoryId = new Map<string, BudgetRow>();
  const childrenByParentId = new Map<string, BudgetRow[]>();
  for (const row of budgetRows) {
    if (row.parentCategoryId === null) {
      parentByCategoryId.set(row.categoryId, row);
    } else {
      const list = childrenByParentId.get(row.parentCategoryId) ?? [];
      list.push(row);
      childrenByParentId.set(row.parentCategoryId, list);
    }
  }

  const groupKeys = new Set<string>([...parentByCategoryId.keys(), ...childrenByParentId.keys()]);

  const groups: BudgetGroup[] = [];
  for (const parentId of groupKeys) {
    const parent = parentByCategoryId.get(parentId) ?? null;
    const children = (childrenByParentId.get(parentId) ?? []).sort((a, b) =>
      a.categoryName.localeCompare(b.categoryName, "pt-BR"),
    );

    const childrenBudgeted = children.reduce((s, c) => s + c.amountCents, 0);
    const budgetedCents = (parent?.amountCents ?? 0) + childrenBudgeted;

    // Parent's spent already aggregates all children's transactions (whether
    // they have their own budget or not). When the parent has no budget row,
    // we fall back to summing the children's spent.
    const spentCents = parent ? parent.spentCents : children.reduce((s, c) => s + c.spentCents, 0);
    const forecastCents = parent
      ? parent.forecastCents
      : children.reduce((s, c) => s + c.forecastCents, 0);

    // Projection: when the parent has its own budget its buckets already
    // aggregate the children (per the SQL), so its projection is the group's.
    // Otherwise sum the children's projections and re-derive the overrun.
    let projectedCents: number;
    let projectionConfidence: ProjectionConfidence;
    if (parent) {
      projectedCents = parent.projectedCents;
      projectionConfidence = parent.projectionConfidence;
    } else {
      projectedCents = children.reduce((s, c) => s + c.projectedCents, 0);
      projectionConfidence = children.reduce<ProjectionConfidence>(
        (best, c) => maxConfidence(best, c.projectionConfidence),
        "none",
      );
    }
    const willOverrun =
      projectionConfidence !== "none" && budgetedCents > 0 && projectedCents > budgetedCents;
    const projectedOverCents = willOverrun ? projectedCents - budgetedCents : 0;

    // Resolve display info for the parent category from either source.
    const meta = parent
      ? {
          name: parent.categoryName,
          color: parent.categoryColor,
          icon: parent.categoryIcon,
        }
      : children[0]
        ? {
            name: children[0].parentName ?? "Sem categoria",
            color: null,
            icon: null,
          }
        : { name: "Sem categoria", color: null, icon: null };

    groups.push({
      parentCategoryId: parentId,
      parentCategoryName: meta.name,
      parentCategoryColor: meta.color,
      parentCategoryIcon: meta.icon,
      parentRow: parent,
      children,
      budgetedCents,
      spentCents,
      forecastCents,
      pctUsed: budgetedCents > 0 ? (spentCents / budgetedCents) * 100 : 0,
      projectedCents,
      willOverrun,
      projectedOverCents,
      projectionConfidence,
    });
  }

  // If the parent has no budget, we look up its display info (name/icon/color)
  // from a separate query, since our budget rows wouldn't carry it.
  const orphanParentIds = groups.filter((g) => !g.parentRow).map((g) => g.parentCategoryId);
  if (orphanParentIds.length > 0) {
    const parentMeta = await db
      .select({
        id: categories.id,
        name: categories.name,
        color: categories.color,
        icon: categories.icon,
      })
      .from(categories)
      .where(and(eq(categories.userId, userId), inArray(categories.id, orphanParentIds)));
    const metaById = new Map(parentMeta.map((m) => [m.id, m]));
    for (const g of groups) {
      if (g.parentRow) continue;
      const meta = metaById.get(g.parentCategoryId);
      if (meta) {
        g.parentCategoryName = meta.name;
        g.parentCategoryColor = meta.color ?? null;
        g.parentCategoryIcon = meta.icon ?? null;
      }
    }
  }

  groups.sort((a, b) => a.parentCategoryName.localeCompare(b.parentCategoryName, "pt-BR"));

  const totalBudgeted = groups.reduce((acc, g) => acc + g.budgetedCents, 0);
  const totalSpent = groups.reduce((acc, g) => acc + g.spentCents, 0);
  const totalForecast = groups.reduce((acc, g) => acc + g.forecastCents, 0);

  // Top-level expense categories not yet budgeted this month.
  const budgetedCategoryIds = budgetRows.map((b) => b.categoryId);
  const unbudgeted = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(
      and(
        eq(categories.userId, userId),
        eq(categories.type, "expense"),
        isNull(categories.parentId),
        budgetedCategoryIds.length > 0 ? notInArray(categories.id, budgetedCategoryIds) : or(),
      ),
    )
    .orderBy(categories.name);

  return {
    month: monthStart,
    budgets: budgetRows,
    groups,
    unbudgetedCategoryIds: unbudgeted.map((c) => c.id),
    unbudgetedCategoryNames: unbudgeted.map((c) => c.name),
    totalBudgetedCents: totalBudgeted,
    totalSpentCents: totalSpent,
    totalForecastCents: totalForecast,
    daysElapsed,
    daysInMonth,
    includeForecasts,
  };
}

// Returns the SQL fragment to use as the "when this transaction counts"
// date inside a sub-query. Assumes aliases `t` for transactions and `ci`
// for credit_card_invoices.
export function bucketExprInSubquery(mode: CreditCardReportMode) {
  switch (mode) {
    case "installment_date":
      return sql`t.date`;
    case "purchase_date":
      return sql`COALESCE(t.purchase_date, t.date)`;
    case "invoice_date":
      return sql`CASE
        WHEN t.credit_card_id IS NOT NULL AND ci.reference_month IS NOT NULL
          THEN ci.reference_month
        ELSE t.date
      END`;
  }
}

const CONFIDENCE_RANK: Record<ProjectionConfidence, number> = { none: 0, low: 1, high: 2 };
function maxConfidence(a: ProjectionConfidence, b: ProjectionConfidence): ProjectionConfidence {
  return CONFIDENCE_RANK[b] > CONFIDENCE_RANK[a] ? b : a;
}

// Shifts a YYYY-MM-01 key by whole months, returning YYYY-MM-01.
function addMonthsToKey(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number) as [number, number, number];
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

export function lastDayOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number, number];
  const last = new Date(y, m, 0);
  return `${y}-${String(m).padStart(2, "0")}-${String(last.getDate()).padStart(2, "0")}`;
}

// Helper available in the page to pick a month we already have data for
// (for the "copy from previous" flow).
export async function listMonthsWithBudgets(userId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ month: budgets.month })
    .from(budgets)
    .where(eq(budgets.userId, userId))
    .orderBy(budgets.month);
  return rows.map((r) => r.month);
}
