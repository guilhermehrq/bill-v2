import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankEntries, descriptionRules, importMappings, transactions } from "@/db/schema";
import type { SuggestDeps } from "./suggest-name";

const HISTORY_LIMIT = 200;

// Escapa curingas do LIKE para o termo vir só de texto.
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export const dbSuggestDeps: SuggestDeps = {
  async loadRules(userId) {
    const rows = await db
      .select()
      .from(descriptionRules)
      .where(eq(descriptionRules.userId, userId));
    return rows.map((r) => ({
      id: r.id,
      matchKey: r.matchKey,
      matchType: r.matchType as "exact" | "contains",
      displayName: r.displayName,
      categoryId: r.categoryId,
      appliesTo: r.appliesTo,
    }));
  },

  async loadResolvedByKey(userId, key) {
    if (!key) return [];
    const rows = await db
      .select({
        name: transactions.description,
        categoryId: transactions.categoryId,
        resolvedAt: bankEntries.resolvedAt,
      })
      .from(bankEntries)
      .innerJoin(
        transactions,
        and(
          eq(transactions.id, bankEntries.resolvedTransactionId),
          eq(transactions.userId, userId),
        ),
      )
      .where(
        and(
          eq(bankEntries.userId, userId),
          eq(bankEntries.merchantKey, key),
          inArray(bankEntries.status, ["linked", "created"]),
        ),
      )
      .orderBy(desc(bankEntries.resolvedAt))
      .limit(HISTORY_LIMIT);
    return rows.map((r) => ({
      name: r.name,
      categoryId: r.categoryId,
      resolvedAt: r.resolvedAt ?? new Date(0),
    }));
  },

  // Todas as transações (inclusive anteriores ao corte): é só leitura de histórico.
  async loadManualHistory(userId, key) {
    const longest = key.split(" ").sort((a, b) => b.length - a.length)[0] ?? "";
    if (longest.length < 3) return [];
    return db
      .select({ description: transactions.description, categoryId: transactions.categoryId })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          sql`${transactions.description} ILIKE ${`%${likeEscape(longest)}%`}`,
        ),
      )
      .orderBy(desc(transactions.date))
      .limit(HISTORY_LIMIT);
  },

  async loadCategoryMapping(userId, pluggyCategory) {
    const [row] = await db
      .select({ targetId: importMappings.targetId })
      .from(importMappings)
      .where(
        and(
          eq(importMappings.userId, userId),
          eq(importMappings.source, "pluggy"),
          eq(importMappings.sourceType, "category"),
          eq(importMappings.sourceValue, pluggyCategory),
          eq(importMappings.targetType, "category"),
        ),
      )
      .limit(1);
    return row?.targetId ?? null;
  },
};
