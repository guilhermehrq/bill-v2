import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { aiUsage } from "@/db/schema";

export type QuotaKind = "pdf" | "chat";

/** Dia civil (AAAA-MM-DD) em America/Sao_Paulo. */
export function quotaDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Consome 1 da cota diária de forma atômica; recusa ao atingir o limite. */
export async function consumeQuota(
  userId: string,
  kind: QuotaKind,
  limit: number,
): Promise<{ ok: true; used: number } | { ok: false; used: number; limit: number }> {
  const day = quotaDay(new Date());

  const rows = await db
    .insert(aiUsage)
    .values({ userId, day, kind, count: 1 })
    .onConflictDoUpdate({
      target: [aiUsage.userId, aiUsage.day, aiUsage.kind],
      set: { count: sql`${aiUsage.count} + 1`, updatedAt: sql`now()` },
      setWhere: sql`${aiUsage.count} < ${limit}`,
    })
    .returning({ count: aiUsage.count });

  const row = rows[0];
  if (row) return { ok: true, used: row.count };

  const current = await db
    .select({ count: aiUsage.count })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), eq(aiUsage.day, day), eq(aiUsage.kind, kind)))
    .limit(1);
  return { ok: false, used: current[0]?.count ?? limit, limit };
}
