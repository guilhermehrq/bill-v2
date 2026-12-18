import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankEntries } from "@/db/schema";
import { todayInSaoPaulo } from "@/features/ai/today";
import type { BatchDeps } from "./batch";
import { createResolveDeps } from "./resolve/deps";

// Só entradas do usuário da sessão, pendentes e já com data de hoje ou anterior.
export function createBatchDeps(): BatchDeps {
  const today = todayInSaoPaulo();
  return {
    resolve: createResolveDeps(),
    today,
    async listPending(userId) {
      return db
        .select()
        .from(bankEntries)
        .where(
          and(
            eq(bankEntries.userId, userId),
            eq(bankEntries.status, "pending"),
            sql`${bankEntries.date} <= ${today}`,
          ),
        )
        .orderBy(asc(bankEntries.date))
        .limit(500);
    },
  };
}
