import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { tenantColumns } from "./_shared";

// Conexão com um item do Meu Pluggy (Open Finance). Só o servidor lê e grava.
export const bankConnections = pgTable(
  "bank_connections",
  {
    ...tenantColumns,
    provider: text().default("pluggy").notNull(),
    externalItemId: text("external_item_id").notNull(),
    institutionName: text("institution_name").notNull(),
    institutionLogoUrl: text("institution_logo_url"),
    consentExpiresAt: timestamp("consent_expires_at", { withTimezone: true }),
    // active | expired | error
    status: text().default("active").notNull(),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastSyncImportId: uuid("last_sync_import_id"),
    lastError: text("last_error"),
  },
  (t) => [
    uniqueIndex("uq_bank_connections_user_item").on(t.userId, t.externalItemId),
    check("chk_bank_connections_status", sql`${t.status} IN ('active', 'expired', 'error')`),
  ],
);

export type BankConnectionRow = typeof bankConnections.$inferSelect;
