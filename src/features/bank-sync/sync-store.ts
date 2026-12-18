import { and, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  bankConnections,
  bankEntries,
  imports,
  importMappings,
  transactions,
  type BankConnectionRow,
  type BankEntryRow,
} from "@/db/schema";

export type NewEntry = typeof bankEntries.$inferInsert;

export type MappingRow = {
  id: string;
  userId: string;
  connectionId: string;
  sourceValue: string; // id da conta na Pluggy
  targetType: "account" | "card" | "category" | "ignore";
  targetId: string | null;
  cutoffDate: string | null;
};

export type ImportCounts = {
  rowCount: number;
  importedCount: number;
  skippedCount: number;
  errorCount: number;
  status: "success" | "partial_failure" | "failed";
};

// Acesso a dados do sync. O sync.ts só fala com esta interface (fake em memória nos testes).
export interface SyncStore {
  listActiveConnections(userId?: string): Promise<BankConnectionRow[]>;
  getConnection(connectionId: string): Promise<BankConnectionRow | null>;
  listMappings(connectionId: string): Promise<MappingRow[]>;
  findEntry(connectionId: string, externalId: string): Promise<BankEntryRow | null>;
  findResolvedByFingerprint(
    connectionId: string,
    fingerprint: string,
    excludeExternalId: string,
  ): Promise<BankEntryRow | null>;
  insertEntry(values: NewEntry): Promise<BankEntryRow>;
  updateEntry(id: string, patch: Partial<BankEntryRow>): Promise<void>;
  markSuperseded(oldId: string, newId: string): Promise<void>;
  relinkTransaction(transactionId: string, newExternalId: string): Promise<void>;
  listWindowEntries(mappingId: string, dateFrom: string): Promise<BankEntryRow[]>;
  // Pendentes ainda sem sugestão (ex.: entradas futuras cuja data chegou).
  listPendingWithoutSuggestion(connectionId: string): Promise<{ id: string }[]>;
  saveConnectionState(connectionId: string, patch: Partial<BankConnectionRow>): Promise<void>;
  createImportRecord(userId: string, filename: string): Promise<string>;
  finishImportRecord(id: string, counts: ImportCounts): Promise<void>;
}

const RESOLVED = ["linked", "created", "ignored", "changed"] as const;

// Toda leitura e escrita leva o userId da conexão: o cron roda sem sessão, então a
// segurança vem de nunca confiar em id solto.
export function createDbSyncStore(): SyncStore {
  return {
    async listActiveConnections(userId) {
      return db
        .select()
        .from(bankConnections)
        .where(userId ? eq(bankConnections.userId, userId) : undefined);
    },
    async getConnection(connectionId) {
      const [row] = await db
        .select()
        .from(bankConnections)
        .where(eq(bankConnections.id, connectionId))
        .limit(1);
      return row ?? null;
    },
    async listMappings(connectionId) {
      const rows = await db
        .select()
        .from(importMappings)
        .where(eq(importMappings.connectionId, connectionId));
      return rows.map((r) => ({
        id: r.id,
        userId: r.userId,
        connectionId,
        sourceValue: r.sourceValue,
        targetType: r.targetType,
        targetId: r.targetId,
        cutoffDate: r.cutoffDate,
      }));
    },
    async findEntry(connectionId, externalId) {
      const [row] = await db
        .select()
        .from(bankEntries)
        .where(
          and(eq(bankEntries.connectionId, connectionId), eq(bankEntries.externalId, externalId)),
        )
        .limit(1);
      return row ?? null;
    },
    async findResolvedByFingerprint(connectionId, fingerprint, excludeExternalId) {
      const [row] = await db
        .select()
        .from(bankEntries)
        .where(
          and(
            eq(bankEntries.connectionId, connectionId),
            eq(bankEntries.fingerprint, fingerprint),
            ne(bankEntries.externalId, excludeExternalId),
            inArray(bankEntries.status, [...RESOLVED]),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    async insertEntry(values) {
      const [row] = await db.insert(bankEntries).values(values).returning();
      return row!;
    },
    async updateEntry(id, patch) {
      await db
        .update(bankEntries)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(bankEntries.id, id));
    },
    async markSuperseded(oldId, newId) {
      await db
        .update(bankEntries)
        .set({ status: "superseded", supersededById: newId, updatedAt: new Date() })
        .where(eq(bankEntries.id, oldId));
    },
    // Só troca o id externo do lançamento: valor, data, descrição e categoria não mudam.
    async relinkTransaction(transactionId, newExternalId) {
      await db
        .update(transactions)
        .set({ sourceExternalId: newExternalId })
        .where(eq(transactions.id, transactionId));
    },
    async listWindowEntries(mappingId, dateFrom) {
      return db
        .select()
        .from(bankEntries)
        .where(
          and(
            eq(bankEntries.mappingId, mappingId),
            ne(bankEntries.status, "superseded"),
            // A janela é a que o Pluggy filtra (a data da transação), não a data efetiva da parcela.
            gte(bankEntries.date, dateFrom),
          ),
        );
    },
    async listPendingWithoutSuggestion(connectionId) {
      return db
        .select({ id: bankEntries.id })
        .from(bankEntries)
        .where(
          and(
            eq(bankEntries.connectionId, connectionId),
            eq(bankEntries.status, "pending"),
            isNull(bankEntries.suggestion),
          ),
        );
    },
    async saveConnectionState(connectionId, patch) {
      await db
        .update(bankConnections)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(bankConnections.id, connectionId));
    },
    async createImportRecord(userId, filename) {
      const [row] = await db
        .insert(imports)
        .values({ userId, source: "pluggy", filename, status: "processing" })
        .returning({ id: imports.id });
      return row!.id;
    },
    async finishImportRecord(id, counts) {
      await db
        .update(imports)
        .set({ ...counts, finishedAt: sql`now()`, updatedAt: new Date() })
        .where(eq(imports.id, id));
    },
  };
}
