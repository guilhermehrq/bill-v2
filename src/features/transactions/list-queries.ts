import "server-only";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "@/db";
import { accounts, creditCards, transactions } from "@/db/schema";
import { getUserSettings } from "@/features/settings/queries";

export type StatementMode = "cashflow" | "all_entries";

export type TransactionFilters = {
  from?: string | undefined; // YYYY-MM-DD
  to?: string | undefined;
  accountIds?: string[] | undefined;
  cardIds?: string[] | undefined;
  invoiceIds?: string[] | undefined;
  categoryIds?: string[] | undefined;
  types?: ("income" | "expense" | "transfer")[] | undefined;
  search?: string | undefined;
  mode?: StatementMode | undefined;
};

export type AccountRef = {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
};

export type CategoryRef = {
  id: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  parentName: string | null;
  parentColor: string | null;
  parentIcon: string | null;
  amountCents: number;
};

export type TransactionListItem = {
  id: string;
  description: string;
  amountCents: number;
  // Amount to display in the list. Equals `amountCents`, except when filtering
  // by category on a split transaction — then it's the sum of the splits that
  // match the active category filter (the portion the user is looking at).
  displayAmountCents: number;
  type: "income" | "expense" | "transfer";
  date: string;
  isPaid: boolean;
  notes: string | null;
  transferDirection: "in" | "out" | null;
  transferPairId: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  recurrenceId: string | null;
  tags: string[];
  account: AccountRef | null;
  card: { id: string; name: string; color: string | null; icon: string | null } | null;
  pairAccount: AccountRef | null;
  category: CategoryRef | null; // fatia principal (maior); null = sem categoria
  categories: CategoryRef[];
  reimbursedCents: number; // total abated from this expense (0 in gross mode or if none)
  reimbursementCount: number; // # of distinct expenses this reimbursement links to (0 otherwise)
};

const PAGE_SIZE = 50;

export async function searchTransactions(
  userId: string,
  filters: TransactionFilters,
  page = 0,
  pageSize = PAGE_SIZE,
): Promise<{ items: TransactionListItem[]; hasMore: boolean; total: number }> {
  const clauses: SQL[] = [eq(transactions.userId, userId)];

  if (filters.from) clauses.push(gte(transactions.date, filters.from));
  if (filters.to) clauses.push(lte(transactions.date, filters.to));
  if (filters.types && filters.types.length > 0)
    clauses.push(inArray(transactions.type, filters.types));
  if (filters.accountIds && filters.accountIds.length > 0)
    clauses.push(inArray(transactions.accountId, filters.accountIds));
  if (filters.cardIds && filters.cardIds.length > 0)
    clauses.push(inArray(transactions.creditCardId, filters.cardIds));
  if (filters.invoiceIds && filters.invoiceIds.length > 0)
    clauses.push(inArray(transactions.invoiceId, filters.invoiceIds));
  if (filters.categoryIds && filters.categoryIds.length > 0) {
    clauses.push(sql`EXISTS (
      SELECT 1 FROM transaction_category_splits tcs
      WHERE tcs.transaction_id = ${transactions.id}
        AND tcs.category_id IN (${sql.join(
          filters.categoryIds.map((id) => sql`${id}`),
          sql`, `,
        )})
    )`);
  }
  if (filters.search && filters.search.trim().length > 0) {
    const term = filters.search.trim();
    clauses.push(
      or(
        sql`${transactions.description} ILIKE ${"%" + term + "%"}`,
        sql`similarity(${transactions.description}, ${term}) > 0.3`,
      )!,
    );
  }

  const filteringByCard = Boolean(filters.cardIds && filters.cardIds.length > 0);

  // Statement mode filtering:
  //  - cashflow: only entries that affect the cash balance directly. Hide
  //    individual card purchases (they'll be replaced by virtual invoice rows
  //    elsewhere). Keep transfers, account income/expense, and invoice payments.
  //    Exception: when the user filters by a specific card, surface that card's
  //    individual purchases (otherwise the filter would return nothing).
  //  - all_entries: show everything except invoice payments (avoid duplication
  //    with the individual card purchases that ARE shown in this mode).
  if (filters.mode === "cashflow") {
    if (!filteringByCard) clauses.push(isNull(transactions.creditCardId));
  } else if (filters.mode === "all_entries") {
    clauses.push(sql`NOT (${transactions.tags} @> ARRAY['pagamento-fatura']::text[])`);
  }

  // For transfers we render two rows from the DB (one per leg). To avoid
  // duplicating the user's perceived "movement", we hide the OUT side and
  // keep the IN side, then derive the source via transferPairId.
  // Exception: when the user filters by source-account or source-card, the
  // OUT rows are what they want; in that case we leave both legs visible.
  const filteringByAccountSubset =
    (filters.accountIds && filters.accountIds.length > 0) ||
    (filters.cardIds && filters.cardIds.length > 0);
  if (!filteringByAccountSubset) {
    clauses.push(or(ne(transactions.type, "transfer"), eq(transactions.transferDirection, "in"))!);
  }

  const where = and(...clauses);

  const [{ count }] = (await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(transactions)
    .where(where)) as [{ count: number }];

  const rows = await db
    .select({
      id: transactions.id,
      description: transactions.description,
      amountCents: transactions.amountCents,
      type: transactions.type,
      date: transactions.date,
      isPaid: transactions.isPaid,
      notes: transactions.notes,
      transferDirection: transactions.transferDirection,
      transferPairId: transactions.transferPairId,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
      recurrenceId: transactions.recurrenceId,
      tags: transactions.tags,
      accountId: accounts.id,
      accountName: accounts.name,
      accountColor: accounts.color,
      accountIcon: accounts.icon,
      cardId: creditCards.id,
      cardName: creditCards.name,
      cardColor: creditCards.color,
      cardIcon: creditCards.icon,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .leftJoin(creditCards, eq(transactions.creditCardId, creditCards.id))
    .where(where)
    .orderBy(desc(transactions.date), desc(transactions.createdAt))
    .limit(pageSize)
    .offset(page * pageSize);

  // Fetch category splits for all transactions on this page.
  const txIds = rows.map((r) => r.id);
  const catByTx = new Map<string, CategoryRef[]>();
  if (txIds.length > 0) {
    const splitRows = await db.execute(sql`
      SELECT s.transaction_id, s.amount_cents,
             c.id AS category_id, c.name AS name, c.color AS color, c.icon AS icon,
             p.name AS parent_name, p.color AS parent_color, p.icon AS parent_icon
      FROM transaction_category_splits s
      LEFT JOIN categories c ON c.id = s.category_id
      LEFT JOIN categories p ON p.id = c.parent_id
      WHERE s.user_id = ${userId}
        AND s.transaction_id IN (${sql.join(
          txIds.map((id) => sql`${id}`),
          sql`, `,
        )})
      ORDER BY s.amount_cents DESC
    `);
    for (const r of splitRows) {
      const tid = r.transaction_id as string;
      const list = catByTx.get(tid) ?? [];
      list.push({
        id: (r.category_id as string | null) ?? null,
        name: (r.name as string | null) ?? "Sem categoria",
        color: (r.color as string | null) ?? null,
        icon: (r.icon as string | null) ?? null,
        parentName: (r.parent_name as string | null) ?? null,
        parentColor: (r.parent_color as string | null) ?? null,
        parentIcon: (r.parent_icon as string | null) ?? null,
        amountCents: Number(r.amount_cents),
      });
      catByTx.set(tid, list);
    }
  }

  const settings = await getUserSettings(userId);
  const netMode = settings.reimbursementViewMode === "net";

  const reimbursedByExpense = new Map<string, number>();
  const linkedExpensesByReimb = new Map<string, Set<string>>();
  if (netMode && txIds.length > 0) {
    const allocRows = await db.execute(sql`
      SELECT reimbursement_transaction_id, expense_transaction_id, amount_cents
      FROM reimbursement_allocations
      WHERE user_id = ${userId}
        AND (reimbursement_transaction_id IN (${sql.join(
          txIds.map((id) => sql`${id}`),
          sql`, `,
        )})
          OR expense_transaction_id IN (${sql.join(
            txIds.map((id) => sql`${id}`),
            sql`, `,
          )}))
    `);
    for (const r of allocRows) {
      const exp = r.expense_transaction_id as string;
      const reimb = r.reimbursement_transaction_id as string;
      reimbursedByExpense.set(exp, (reimbursedByExpense.get(exp) ?? 0) + Number(r.amount_cents));
      let set = linkedExpensesByReimb.get(reimb);
      if (!set) {
        set = new Set<string>();
        linkedExpensesByReimb.set(reimb, set);
      }
      set.add(exp);
    }
  }

  // For visible transfers, fetch the paired account in one extra query.
  const pairIds = rows
    .filter((r) => r.type === "transfer" && r.transferPairId)
    .map((r) => r.transferPairId as string);
  const pairAccountByPairId = new Map<string, AccountRef>();
  if (pairIds.length > 0) {
    const pairRows = await db
      .select({
        pairId: transactions.id,
        accountId: accounts.id,
        accountName: accounts.name,
        accountColor: accounts.color,
        accountIcon: accounts.icon,
      })
      .from(transactions)
      .leftJoin(accounts, eq(transactions.accountId, accounts.id))
      .where(and(eq(transactions.userId, userId), inArray(transactions.id, pairIds)));
    for (const p of pairRows) {
      if (p.accountId) {
        pairAccountByPairId.set(p.pairId, {
          id: p.accountId,
          name: p.accountName!,
          color: p.accountColor,
          icon: p.accountIcon,
        });
      }
    }
  }

  const categoryFilter =
    filters.categoryIds && filters.categoryIds.length > 0 ? new Set(filters.categoryIds) : null;

  const items = rows.map<TransactionListItem>((r) => {
    const cats = catByTx.get(r.id) ?? [];
    const fullAmount = Number(r.amountCents);
    // When a category filter is active, show only the portion allocated to the
    // filtered category/categories on split transactions.
    const displayAmountCents = categoryFilter
      ? cats
          .filter((c) => c.id && categoryFilter.has(c.id))
          .reduce((sum, c) => sum + c.amountCents, 0) || fullAmount
      : fullAmount;
    return {
      id: r.id,
      description: r.description,
      amountCents: fullAmount,
      displayAmountCents,
      type: r.type,
      date: r.date,
      isPaid: r.isPaid,
      notes: r.notes,
      transferDirection: r.transferDirection,
      transferPairId: r.transferPairId,
      installmentNumber: r.installmentNumber,
      installmentTotal: r.installmentTotal,
      recurrenceId: r.recurrenceId,
      tags: r.tags ?? [],
      account: r.accountId
        ? {
            id: r.accountId,
            name: r.accountName!,
            color: r.accountColor,
            icon: r.accountIcon,
          }
        : null,
      card: r.cardId
        ? { id: r.cardId, name: r.cardName!, color: r.cardColor, icon: r.cardIcon }
        : null,
      pairAccount: r.transferPairId ? (pairAccountByPairId.get(r.transferPairId) ?? null) : null,
      categories: cats,
      category: cats[0] ?? null,
      reimbursedCents: reimbursedByExpense.get(r.id) ?? 0,
      reimbursementCount: linkedExpensesByReimb.get(r.id)?.size ?? 0,
    };
  });

  return {
    items,
    hasMore: (page + 1) * pageSize < count,
    total: count,
  };
}

export async function getTransactionById(
  userId: string,
  id: string,
): Promise<TransactionListItem | null> {
  const [row] = await db
    .select({
      id: transactions.id,
      description: transactions.description,
      amountCents: transactions.amountCents,
      type: transactions.type,
      date: transactions.date,
      isPaid: transactions.isPaid,
      notes: transactions.notes,
      transferDirection: transactions.transferDirection,
      transferPairId: transactions.transferPairId,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
      recurrenceId: transactions.recurrenceId,
      tags: transactions.tags,
      accountId: accounts.id,
      accountName: accounts.name,
      accountColor: accounts.color,
      accountIcon: accounts.icon,
      cardId: creditCards.id,
      cardName: creditCards.name,
      cardColor: creditCards.color,
      cardIcon: creditCards.icon,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .leftJoin(creditCards, eq(transactions.creditCardId, creditCards.id))
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
    .limit(1);

  if (!row) return null;

  // Fetch category splits for this transaction.
  const splitRows = await db.execute(sql`
    SELECT s.transaction_id, s.amount_cents,
           c.id AS category_id, c.name AS name, c.color AS color, c.icon AS icon,
           p.name AS parent_name, p.color AS parent_color, p.icon AS parent_icon
    FROM transaction_category_splits s
    LEFT JOIN categories c ON c.id = s.category_id
    LEFT JOIN categories p ON p.id = c.parent_id
    WHERE s.user_id = ${userId}
      AND s.transaction_id = ${id}
    ORDER BY s.amount_cents DESC
  `);
  const categories: CategoryRef[] = splitRows.map((r) => ({
    id: (r.category_id as string | null) ?? null,
    name: (r.name as string | null) ?? "Sem categoria",
    color: (r.color as string | null) ?? null,
    icon: (r.icon as string | null) ?? null,
    parentName: (r.parent_name as string | null) ?? null,
    parentColor: (r.parent_color as string | null) ?? null,
    parentIcon: (r.parent_icon as string | null) ?? null,
    amountCents: Number(r.amount_cents),
  }));

  return {
    id: row.id,
    description: row.description,
    amountCents: Number(row.amountCents),
    displayAmountCents: Number(row.amountCents),
    type: row.type,
    date: row.date,
    isPaid: row.isPaid,
    notes: row.notes,
    transferDirection: row.transferDirection,
    transferPairId: row.transferPairId,
    installmentNumber: row.installmentNumber,
    installmentTotal: row.installmentTotal,
    recurrenceId: row.recurrenceId,
    tags: row.tags ?? [],
    account: row.accountId
      ? {
          id: row.accountId,
          name: row.accountName!,
          color: row.accountColor,
          icon: row.accountIcon,
        }
      : null,
    card: row.cardId
      ? { id: row.cardId, name: row.cardName!, color: row.cardColor, icon: row.cardIcon }
      : null,
    pairAccount: null,
    categories,
    category: categories[0] ?? null,
    reimbursedCents: 0,
    reimbursementCount: 0,
  };
}

// Helper for asc ordering — unused import guard (keeps tree-shaking happy while signalling intent).
void asc;
void isNotNull;
