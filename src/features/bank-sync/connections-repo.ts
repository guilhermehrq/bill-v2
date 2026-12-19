import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, bankConnections, creditCards, importMappings } from "@/db/schema";
import type { ConnectionsRepo } from "./connections";

export function createDbConnectionsRepo(): ConnectionsRepo {
  return {
    async findConnection(userId, connectionId) {
      const [row] = await db
        .select({
          id: bankConnections.id,
          externalItemId: bankConnections.externalItemId,
          institutionName: bankConnections.institutionName,
        })
        .from(bankConnections)
        .where(and(eq(bankConnections.id, connectionId), eq(bankConnections.userId, userId)))
        .limit(1);
      return row ?? null;
    },
    async findConnectionByItem(userId, itemId) {
      const [row] = await db
        .select({ id: bankConnections.id })
        .from(bankConnections)
        .where(and(eq(bankConnections.externalItemId, itemId), eq(bankConnections.userId, userId)))
        .limit(1);
      return row ?? null;
    },
    async insertConnection(userId, v) {
      const [row] = await db
        .insert(bankConnections)
        .values({ userId, ...v })
        .returning({ id: bankConnections.id });
      return row!;
    },
    async listMappings(userId, connectionId) {
      const rows = await db
        .select()
        .from(importMappings)
        .where(
          and(eq(importMappings.connectionId, connectionId), eq(importMappings.userId, userId)),
        );
      return rows.map((r) => ({
        id: r.id,
        sourceType: r.sourceType,
        sourceValue: r.sourceValue,
        externalLabel: r.externalLabel,
      }));
    },
    async upsertMapping(userId, v) {
      const values = {
        userId,
        source: "pluggy",
        connectionId: v.connectionId,
        sourceType: v.sourceType,
        sourceValue: v.sourceValue,
        targetType: v.targetType,
        targetId: v.targetId,
        cutoffDate: v.cutoffDate,
        externalLabel: v.externalLabel,
      } as const;
      await db
        .insert(importMappings)
        .values(values)
        .onConflictDoUpdate({
          target: [
            importMappings.userId,
            importMappings.source,
            importMappings.sourceType,
            importMappings.sourceValue,
          ],
          set: {
            connectionId: v.connectionId,
            targetType: v.targetType,
            targetId: v.targetId,
            cutoffDate: v.cutoffDate,
            externalLabel: v.externalLabel,
            updatedAt: new Date(),
          },
        });
    },
    async ownsAccount(userId, id) {
      const [row] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.id, id), eq(accounts.userId, userId), eq(accounts.archived, false)))
        .limit(1);
      return !!row;
    },
    async ownsCard(userId, id) {
      const [row] = await db
        .select({ id: creditCards.id })
        .from(creditCards)
        .where(
          and(
            eq(creditCards.id, id),
            eq(creditCards.userId, userId),
            eq(creditCards.archived, false),
          ),
        )
        .limit(1);
      return !!row;
    },
    async applyRenewal(userId, connectionId, v) {
      await db.transaction(async (tx) => {
        await tx
          .update(bankConnections)
          .set({
            externalItemId: v.newItemId,
            institutionName: v.institutionName,
            consentExpiresAt: v.consentExpiresAt,
            status: "active",
            lastError: null,
            updatedAt: new Date(),
          })
          .where(and(eq(bankConnections.id, connectionId), eq(bankConnections.userId, userId)));
        for (const m of v.mappings) {
          await tx
            .update(importMappings)
            .set({ sourceValue: m.newSourceValue, updatedAt: new Date() })
            .where(and(eq(importMappings.id, m.mappingId), eq(importMappings.userId, userId)));
        }
      });
    },
  };
}
