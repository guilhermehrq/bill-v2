import { and, count, eq, lte } from "drizzle-orm";
import { db } from "@/db";
import { bankConnections, bankEntries, importMappings } from "@/db/schema";
import { buildOverview, type ConnectionOverview, type MapRow } from "./overview";

export type { ConnectionOverview };

export async function getConnectionsOverview(userId: string): Promise<ConnectionOverview[]> {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
    new Date(),
  );
  const [conns, maps, counts] = await Promise.all([
    db.select().from(bankConnections).where(eq(bankConnections.userId, userId)),
    db.select().from(importMappings).where(eq(importMappings.userId, userId)),
    db
      .select({ connectionId: bankEntries.connectionId, n: count() })
      .from(bankEntries)
      .where(
        and(
          eq(bankEntries.userId, userId),
          eq(bankEntries.status, "pending"),
          lte(bankEntries.date, today),
        ),
      )
      .groupBy(bankEntries.connectionId),
  ]);
  return buildOverview(
    conns,
    maps.filter((m) => m.connectionId !== null) as unknown as MapRow[],
    new Map(counts.map((c) => [c.connectionId, Number(c.n)])),
    new Date(),
  );
}
