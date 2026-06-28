import "server-only";
import { and, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  creditCardInvoices,
  creditCards,
  transactionCategorySplits,
  transactions,
} from "@/db/schema";
import {
  searchTransactions,
  type StatementMode,
  type TransactionFilters,
  type TransactionListItem,
} from "./list-queries";

export type InvoiceListItem = {
  kind: "invoice";
  id: string;
  date: string; // due_date
  cardId: string;
  cardName: string;
  cardColor: string | null;
  cardIcon: string | null;
  referenceMonth: string;
  totalCents: number;
  paidCents: number;
  remainingCents: number;
  status: "open" | "closed" | "paid" | "overdue" | "partial";
};

export type TxListItem = TransactionListItem & { kind: "transaction" };

export type StatementItem = TxListItem | InvoiceListItem;

export type StatementTotals =
  | {
      mode: "all_entries";
      incomeCents: number;
      expenseCents: number;
      totalCents: number; // income - expense
    }
  | {
      mode: "cashflow";
      previousBalanceCents: number; // balance just before `from`
      realizedIncomeCents: number;
      forecastedIncomeCents: number;
      realizedExpenseCents: number;
      forecastedExpenseCents: number;
      // Saldo atual = previous + realized in/out
      currentBalanceCents: number;
      // Previsão = current + forecasted in/out
      forecastBalanceCents: number;
    };

export async function loadStatement(
  userId: string,
  filters: TransactionFilters,
  page: number,
): Promise<{
  items: StatementItem[];
  hasMore: boolean;
  total: number;
  totals: StatementTotals;
}> {
  const mode: StatementMode = filters.mode ?? "all_entries";

  const result = await searchTransactions(userId, filters, page);
  const txItems: TxListItem[] = result.items.map((t) => ({ ...t, kind: "transaction" as const }));

  // Virtual invoice rows only make sense in cashflow mode and when not scoped to
  // a single account or card: filtering by a card surfaces its real purchases
  // instead (so the invoice would double up), and filtering by an account hides
  // card bills entirely.
  const filteringBySubset = Boolean(
    (filters.accountIds && filters.accountIds.length > 0) ||
    (filters.cardIds && filters.cardIds.length > 0),
  );
  let invoiceItems: InvoiceListItem[] = [];
  if (mode === "cashflow" && !filteringBySubset) {
    invoiceItems = await loadInvoiceVirtualItems(userId, filters);
  }

  // Merge and sort by date descending. Use createdAt-equivalent tie-breaker
  // by keeping invoices before transactions on the same date for visual clarity.
  const merged: StatementItem[] = [...txItems, ...invoiceItems].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.kind !== b.kind) return a.kind === "invoice" ? -1 : 1;
    return 0;
  });

  const totals = await computeTotals(userId, filters, mode);

  return {
    items: merged,
    hasMore: result.hasMore,
    total: result.total + invoiceItems.length,
    totals,
  };
}

async function loadInvoiceVirtualItems(
  userId: string,
  filters: TransactionFilters,
): Promise<InvoiceListItem[]> {
  const clauses = [eq(creditCardInvoices.userId, userId)];
  if (filters.from) clauses.push(gte(creditCardInvoices.dueDate, filters.from));
  if (filters.to) clauses.push(lte(creditCardInvoices.dueDate, filters.to));
  // Only show invoices that aren't fully paid AND are at least closed (no point
  // listing an "open" invoice that's still receiving purchases).
  clauses.push(sql`${creditCardInvoices.status} IN ('closed', 'overdue', 'partial', 'paid')`);

  const rows = await db
    .select({
      id: creditCardInvoices.id,
      dueDate: creditCardInvoices.dueDate,
      referenceMonth: creditCardInvoices.referenceMonth,
      totalCents: creditCardInvoices.totalCents,
      paidCents: creditCardInvoices.paidCents,
      status: creditCardInvoices.status,
      cardId: creditCards.id,
      cardName: creditCards.name,
      cardColor: creditCards.color,
      cardIcon: creditCards.icon,
    })
    .from(creditCardInvoices)
    .innerJoin(creditCards, eq(creditCardInvoices.creditCardId, creditCards.id))
    .where(and(...clauses));

  return rows.map<InvoiceListItem>((r) => {
    const total = Number(r.totalCents);
    const paid = Number(r.paidCents);
    return {
      kind: "invoice" as const,
      id: r.id,
      date: r.dueDate,
      cardId: r.cardId,
      cardName: r.cardName,
      cardColor: r.cardColor,
      cardIcon: r.cardIcon,
      referenceMonth: r.referenceMonth,
      totalCents: total,
      paidCents: paid,
      remainingCents: Math.max(0, total - paid),
      status: r.status,
    };
  });
}

// Adds the account/card/type/search scoping clauses that `searchTransactions`
// applies, so the bottom-bar totals always reflect what the visible list
// contains. Category scoping is handled separately (via the split table) because
// totals must sum the per-category split amount, not the whole transaction.
function appendListFilters(clauses: SQL[], filters: TransactionFilters) {
  if (filters.accountIds && filters.accountIds.length > 0)
    clauses.push(inArray(transactions.accountId, filters.accountIds));
  if (filters.cardIds && filters.cardIds.length > 0)
    clauses.push(inArray(transactions.creditCardId, filters.cardIds));
  if (filters.types && filters.types.length > 0)
    clauses.push(inArray(transactions.type, filters.types));
  if (filters.search && filters.search.trim().length > 0) {
    const term = filters.search.trim();
    clauses.push(
      or(
        sql`${transactions.description} ILIKE ${"%" + term + "%"}`,
        sql`similarity(${transactions.description}, ${term}) > 0.3`,
      )!,
    );
  }
}

async function computeTotals(
  userId: string,
  filters: TransactionFilters,
  mode: StatementMode,
): Promise<StatementTotals> {
  const from = filters.from;
  const to = filters.to;

  const filteringByCard = Boolean(filters.cardIds && filters.cardIds.length > 0);
  const categoryFiltered = Boolean(filters.categoryIds && filters.categoryIds.length > 0);

  // When the user is looking at a single account/card, a transfer is an
  // expense for the source account and an income for the destination. Without
  // such a filter, transfer legs cancel at the user level and we keep them
  // out of income/expense totals.
  const filteringByAccountSubset = Boolean(
    (filters.accountIds && filters.accountIds.length > 0) || filteringByCard,
  );
  const transferAsIncome = filteringByAccountSubset
    ? sql`(${transactions.type} = 'transfer' AND ${transactions.transferDirection} = 'in')`
    : sql`FALSE`;
  const transferAsExpense = filteringByAccountSubset
    ? sql`(${transactions.type} = 'transfer' AND ${transactions.transferDirection} = 'out')`
    : sql`FALSE`;

  // Cashflow balance semantics (saldo, previsão) only apply to an account-scoped
  // view. Filtering by a card or by a category has no "balance", so fall back to
  // plain income/expense entry totals in those cases.
  const useCashflowBalance = mode === "cashflow" && !filteringByCard && !categoryFiltered;

  if (!useCashflowBalance) {
    // Category filter: sum the matching per-category split amounts, not the full
    // transaction amount, so the totals match the per-row values in the list.
    if (categoryFiltered) {
      const clauses: SQL[] = [
        eq(transactions.userId, userId),
        eq(transactionCategorySplits.userId, userId),
        inArray(transactionCategorySplits.categoryId, filters.categoryIds!),
        sql`NOT (${transactions.tags} @> ARRAY['pagamento-fatura']::text[])`,
      ];
      if (from) clauses.push(gte(transactions.date, from));
      if (to) clauses.push(lte(transactions.date, to));
      appendListFilters(clauses, filters);

      const [row] = (await db
        .select({
          income: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactionCategorySplits.amountCents} ELSE 0 END), 0)::bigint`,
          expense: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactionCategorySplits.amountCents} ELSE 0 END), 0)::bigint`,
        })
        .from(transactions)
        .innerJoin(
          transactionCategorySplits,
          eq(transactionCategorySplits.transactionId, transactions.id),
        )
        .where(and(...clauses))) as [{ income: number | string; expense: number | string }];

      const income = Number(row?.income ?? 0);
      const expense = Number(row?.expense ?? 0);
      return {
        mode: "all_entries",
        incomeCents: income,
        expenseCents: expense,
        totalCents: income - expense,
      };
    }

    const clauses: SQL[] = [
      eq(transactions.userId, userId),
      sql`NOT (${transactions.tags} @> ARRAY['pagamento-fatura']::text[])`,
    ];
    if (from) clauses.push(gte(transactions.date, from));
    if (to) clauses.push(lte(transactions.date, to));
    appendListFilters(clauses, filters);

    const [row] = (await db
      .select({
        income: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' OR ${transferAsIncome} THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
        expense: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' OR ${transferAsExpense} THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
      })
      .from(transactions)
      .where(and(...clauses))) as [{ income: number | string; expense: number | string }];

    const income = Number(row?.income ?? 0);
    const expense = Number(row?.expense ?? 0);
    return {
      mode: "all_entries",
      incomeCents: income,
      expenseCents: expense,
      totalCents: income - expense,
    };
  }

  // cashflow: account-only entries (no card purchases). All filters are
  // applied so the totals match the displayed list.
  const baseClauses: SQL[] = [
    eq(transactions.userId, userId),
    sql`${transactions.creditCardId} IS NULL`,
  ];
  appendListFilters(baseClauses, filters);

  // Initial balance respects the account filter: if the user is looking at a
  // single account, only that account's seed counts.
  const accountClauses: SQL[] = [eq(accounts.userId, userId), eq(accounts.archived, false)];
  if (filters.accountIds && filters.accountIds.length > 0)
    accountClauses.push(inArray(accounts.id, filters.accountIds));

  const [initRow] = (await db
    .select({
      total: sql<number>`COALESCE(SUM(${accounts.initialBalanceCents}), 0)::bigint`,
    })
    .from(accounts)
    .where(and(...accountClauses))) as [{ total: number | string }];

  const initialBalance = Number(initRow?.total ?? 0);

  const [prevRow] = from
    ? ((await db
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
        .where(
          and(...baseClauses, eq(transactions.isPaid, true), lt(transactions.date, from)),
        )) as [{ delta: number | string }])
    : [{ delta: 0 }];

  const previousBalance = initialBalance + Number(prevRow?.delta ?? 0);

  // In-range totals. When filtering by an account/card, transfer legs are
  // counted as income (in) or expense (out) for that side; otherwise they
  // are neutral and excluded from these sums.
  // "Realizada" = already paid; "Prevista" = full period expectation
  // (paid + unpaid), so the user can read it as "this is what I expect to
  // make/spend by month-end, partially already realized".
  const [rangeRow] = (await db
    .select({
      realizedIncome: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.isPaid} = true AND (${transactions.type} = 'income' OR ${transferAsIncome}) THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
      totalIncome: sql<number>`COALESCE(SUM(CASE WHEN (${transactions.type} = 'income' OR ${transferAsIncome}) THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
      realizedExpense: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.isPaid} = true AND (${transactions.type} = 'expense' OR ${transferAsExpense}) THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
      totalExpense: sql<number>`COALESCE(SUM(CASE WHEN (${transactions.type} = 'expense' OR ${transferAsExpense}) THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
    })
    .from(transactions)
    .where(
      and(
        ...baseClauses,
        from ? gte(transactions.date, from) : undefined,
        to ? lte(transactions.date, to) : undefined,
      ),
    )) as [
    {
      realizedIncome: number | string;
      totalIncome: number | string;
      realizedExpense: number | string;
      totalExpense: number | string;
    },
  ];

  const realizedIncome = Number(rangeRow?.realizedIncome ?? 0);
  const forecastIncome = Number(rangeRow?.totalIncome ?? 0);
  const realizedExpense = Number(rangeRow?.realizedExpense ?? 0);
  const forecastExpense = Number(rangeRow?.totalExpense ?? 0);

  const currentBalance = previousBalance + realizedIncome - realizedExpense;
  const forecastBalance = previousBalance + forecastIncome - forecastExpense;

  return {
    mode: "cashflow",
    previousBalanceCents: previousBalance,
    realizedIncomeCents: realizedIncome,
    forecastedIncomeCents: forecastIncome,
    realizedExpenseCents: realizedExpense,
    forecastedExpenseCents: forecastExpense,
    currentBalanceCents: currentBalance,
    forecastBalanceCents: forecastBalance,
  };
}
