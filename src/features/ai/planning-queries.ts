import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { budgets, creditCards, goals, recurrences } from "@/db/schema";

/** Orçado atual da categoria no mês (AAAA-MM-01), ou null se não houver. */
export async function loadBudgetAmount(
  userId: string,
  categoryId: string,
  month: string,
): Promise<number | null> {
  const [row] = await db
    .select({ amountCents: budgets.amountCents })
    .from(budgets)
    .where(
      and(eq(budgets.userId, userId), eq(budgets.categoryId, categoryId), eq(budgets.month, month)),
    )
    .limit(1);
  return row ? Number(row.amountCents) : null;
}

/** Quantos orçamentos o usuário tem no mês (AAAA-MM-01). */
export async function countBudgets(userId: string, month: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(budgets)
    .where(and(eq(budgets.userId, userId), eq(budgets.month, month)));
  return row?.n ?? 0;
}

export type GoalState = {
  id: string;
  name: string;
  currentCents: number;
  targetCents: number;
  accountId: string | null;
  archived: boolean;
};

/** Meta do usuário (null se não for dele). */
export async function loadGoal(userId: string, goalId: string): Promise<GoalState | null> {
  const [row] = await db
    .select({
      id: goals.id,
      name: goals.name,
      currentCents: goals.currentCents,
      targetCents: goals.targetCents,
      accountId: goals.accountId,
      archived: goals.archived,
    })
    .from(goals)
    .where(and(eq(goals.id, goalId), eq(goals.userId, userId)))
    .limit(1);
  return row
    ? { ...row, currentCents: Number(row.currentCents), targetCents: Number(row.targetCents) }
    : null;
}

export type RecurrenceState = {
  id: string;
  frequency: string;
  startDate: string;
  description: string;
  amountCents: number;
  endDate: string | null;
  dayOfMonth: number | null;
  active: boolean;
};

/** Recorrência do usuário (null se não for dele). */
export async function loadRecurrence(
  userId: string,
  recurrenceId: string,
): Promise<RecurrenceState | null> {
  const [row] = await db
    .select({
      id: recurrences.id,
      frequency: recurrences.frequency,
      startDate: recurrences.startDate,
      description: recurrences.description,
      amountCents: recurrences.amountCents,
      endDate: recurrences.endDate,
      dayOfMonth: recurrences.dayOfMonth,
      active: recurrences.active,
    })
    .from(recurrences)
    .where(and(eq(recurrences.id, recurrenceId), eq(recurrences.userId, userId)))
    .limit(1);
  return row ? { ...row, amountCents: Number(row.amountCents) } : null;
}

/** Dos cartões pedidos, só os que são do usuário: id → nome. */
export async function ownedCards(userId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: creditCards.id, name: creditCards.name })
    .from(creditCards)
    .where(and(eq(creditCards.userId, userId), inArray(creditCards.id, ids)));
  return new Map(rows.map((r) => [r.id, r.name]));
}
