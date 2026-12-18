import { and, count, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankEntries } from "@/db/schema";
import { todayInSaoPaulo } from "@/features/ai/today";
import { inboxWhere, toInboxRow, type InboxFilters, type InboxRow } from "./inbox-query";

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
