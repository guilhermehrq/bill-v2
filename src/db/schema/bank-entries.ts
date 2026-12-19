import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accounts } from "./accounts";
import { bankConnections } from "./bank-connections";
import { creditCards } from "./credit-cards";
import { importMappings } from "./import-mappings";
import { transactions } from "./transactions";
import { tenantColumns } from "./_shared";

// Caixa de entrada: o que o banco informou, antes da decisão do usuário.
// Sem GRANT para `authenticated`: só o servidor (db) lê e grava, sempre com eq(userId).
export const bankEntries = pgTable(
  "bank_entries",
  {
    ...tenantColumns,
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => bankConnections.id, { onDelete: "cascade" }),
    mappingId: uuid("mapping_id").references(() => importMappings.id, { onDelete: "set null" }),
    externalId: text("external_id").notNull(),
    providerId: text("provider_id"),
    fingerprint: text().notNull(),
    accountId: uuid("account_id").references(() => accounts.id, { onDelete: "cascade" }),
    creditCardId: uuid("credit_card_id").references(() => creditCards.id, {
      onDelete: "cascade",
    }),
    date: date().notNull(),
    purchaseDate: date("purchase_date"),
    effectiveDate: date("effective_date").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    // in | out
    direction: text().notNull(),
    descriptionRaw: text("description_raw").notNull(),
    merchantKey: text("merchant_key").notNull(),
    installmentNumber: smallint("installment_number"),
    installmentTotal: smallint("installment_total"),
    // PENDING | POSTED
    bankStatus: text("bank_status").notNull(),
    raw: jsonb().notNull(),
    // pending | resolving (transitório) | linked | created | ignored | changed | missing | superseded
    status: text().default("pending").notNull(),
    suggestion: jsonb(),
    resolvedTransactionId: uuid("resolved_transaction_id").references(() => transactions.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolution: jsonb(),
    pairEntryId: uuid("pair_entry_id"),
    changeBefore: jsonb("change_before"),
    changeAfter: jsonb("change_after"),
    previousStatus: text("previous_status"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
    missingCount: integer("missing_count").default(0).notNull(),
    lastPayloadHash: text("last_payload_hash").notNull(),
    supersededById: uuid("superseded_by_id"),
  },
  (t) => [
    uniqueIndex("uq_bank_entries_conn_external").on(t.userId, t.connectionId, t.externalId),
    index("idx_bank_entries_user_status_date").on(t.userId, t.status, t.date),
    index("idx_bank_entries_fingerprint").on(t.userId, t.fingerprint),
    index("idx_bank_entries_resolved_tx").on(t.resolvedTransactionId),
    check("chk_bank_entries_amount_positive", sql`${t.amountCents} > 0`),
    check(
      "chk_bank_entries_either_account_or_card",
      sql`(${t.accountId} IS NOT NULL) <> (${t.creditCardId} IS NOT NULL)`,
    ),
    check("chk_bank_entries_direction", sql`${t.direction} IN ('in', 'out')`),
    check("chk_bank_entries_bank_status", sql`${t.bankStatus} IN ('PENDING', 'POSTED')`),
    check(
      "chk_bank_entries_status",
      sql`${t.status} IN ('pending', 'resolving', 'linked', 'created', 'ignored', 'changed', 'missing', 'superseded')`,
    ),
  ],
);

export type BankEntryRow = typeof bankEntries.$inferSelect;
