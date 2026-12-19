import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankEntries, descriptionRules, importMappings, type BankEntryRow } from "@/db/schema";
import type { Suggestion } from "./analyze";

export interface AnalyzeStore {
  loadEntries(
    userId: string,
    entryIds: string[],
  ): Promise<{ entry: BankEntryRow; cutoff: string }[]>;
  saveSuggestion(
    userId: string,
    entryId: string,
    suggestion: Suggestion | null,
    pairEntryId: string | null,
  ): Promise<void>;
  recordRuleHit(userId: string, ruleId: string): Promise<void>;
}

// A análise só escreve em bank_entries (sugestão e par) e nos contadores das regras.
export const dbAnalyzeStore: AnalyzeStore = {
  async loadEntries(userId, entryIds) {
    if (entryIds.length === 0) return [];
    const rows = await db
      .select({ entry: bankEntries, cutoff: importMappings.cutoffDate })
      .from(bankEntries)
      .leftJoin(importMappings, eq(importMappings.id, bankEntries.mappingId))
      .where(and(eq(bankEntries.userId, userId), inArray(bankEntries.id, entryIds)));
    return rows.map((r) => ({ entry: r.entry, cutoff: r.cutoff ?? "0000-01-01" }));
  },
  async saveSuggestion(userId, entryId, suggestion, pairEntryId) {
    await db
      .update(bankEntries)
      .set({ suggestion, pairEntryId, updatedAt: new Date() })
      .where(
        and(
          eq(bankEntries.id, entryId),
          eq(bankEntries.userId, userId),
          eq(bankEntries.status, "pending"),
        ),
      );
  },
  async recordRuleHit(userId, ruleId) {
    await db
      .update(descriptionRules)
      .set({ hits: sql`${descriptionRules.hits} + 1`, lastUsedAt: new Date() })
      .where(and(eq(descriptionRules.id, ruleId), eq(descriptionRules.userId, userId)));
  },
};
