import { and, count, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankEntries } from "@/db/schema";
import { todayInSaoPaulo } from "@/features/ai/today";
import {
  inboxWhere,
  toInboxRow,
  type InboxFilters,
  type InboxRow,
  type InboxTab,
} from "./inbox-query";

export type { InboxFilters, InboxRow };

export async function listInbox(userId: string, filters: InboxFilters): Promise<InboxRow[]> {
  const rows = await db
    .select()
    .from(bankEntries)
    .where(inboxWhere(userId, filters, todayInSaoPaulo()))
    .orderBy(desc(bankEntries.date), desc(bankEntries.createdAt))
    .limit(500);
  return rows.map(toInboxRow);
}

export async function countPending(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(bankEntries)
    .where(
      and(
        eq(bankEntries.userId, userId),
        eq(bankEntries.status, "pending"),
        sql`${bankEntries.date} <= ${todayInSaoPaulo()}`,
      ),
    );
  return Number(row?.n ?? 0);
}

// Quantas entradas há em cada aba (para os contadores das abas).
export async function countByTab(userId: string): Promise<Record<InboxTab, number>> {
  const rows = await db
    .select({ status: bankEntries.status, n: count() })
    .from(bankEntries)
    .where(
      and(
        eq(bankEntries.userId, userId),
        sql`(${bankEntries.status} <> 'pending' OR ${bankEntries.date} <= ${todayInSaoPaulo()})`,
      ),
    )
    .groupBy(bankEntries.status);
  const n = (...s: string[]) =>
    rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + Number(r.n), 0);
  return {
    pending: n("pending"),
    changed: n("changed"),
    missing: n("missing"),
    ignored: n("ignored"),
    resolved: n("linked", "created"),
  };
}
