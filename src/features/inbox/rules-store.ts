import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, categories, creditCards, descriptionRules } from "@/db/schema";
import type { RuleRecord, RulesStore } from "./rules";

const toRecord = (r: typeof descriptionRules.$inferSelect): RuleRecord => ({
  id: r.id,
  matchKey: r.matchKey,
  matchType: r.matchType as "exact" | "contains",
  displayName: r.displayName,
  categoryId: r.categoryId,
  appliesTo: r.appliesTo,
  hits: r.hits,
  lastUsedAt: r.lastUsedAt,
});

const own = (userId: string, id: string) =>
  and(eq(descriptionRules.id, id), eq(descriptionRules.userId, userId));

// Toda consulta leva o userId da sessão.
export function createDbRulesStore(): RulesStore {
  return {
    async list(userId) {
      const rows = await db
        .select()
        .from(descriptionRules)
        .where(eq(descriptionRules.userId, userId))
        .orderBy(desc(descriptionRules.hits), descriptionRules.matchKey);
      return rows.map(toRecord);
    },
    async findByKey(userId, matchKey, matchType, appliesTo) {
      const [r] = await db
        .select()
        .from(descriptionRules)
        .where(
          and(
            eq(descriptionRules.userId, userId),
            eq(descriptionRules.matchKey, matchKey),
            eq(descriptionRules.matchType, matchType),
            eq(descriptionRules.appliesTo, appliesTo),
          ),
        )
        .limit(1);
      return r ? toRecord(r) : null;
    },
    async insert(userId, values) {
      const [r] = await db
        .insert(descriptionRules)
        .values({ userId, ...values })
        .returning();
      return toRecord(r!);
    },
    async update(userId, id, patch) {
      const [r] = await db
        .update(descriptionRules)
        .set({ ...patch, updatedAt: new Date() })
        .where(own(userId, id))
        .returning();
      return r ? toRecord(r) : null;
    },
    async remove(userId, id) {
      const r = await db
        .delete(descriptionRules)
        .where(own(userId, id))
        .returning({ id: descriptionRules.id });
      return r.length > 0;
    },
    async ownsCategory(userId, categoryId) {
      const [r] = await db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.id, categoryId), eq(categories.userId, userId)))
        .limit(1);
      return Boolean(r);
    },
    async ownsDestination(userId, id) {
      const [a] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.id, id), eq(accounts.userId, userId)))
        .limit(1);
      if (a) return true;
      const [c] = await db
        .select({ id: creditCards.id })
        .from(creditCards)
        .where(and(eq(creditCards.id, id), eq(creditCards.userId, userId)))
        .limit(1);
      return Boolean(c);
    },
  };
}
