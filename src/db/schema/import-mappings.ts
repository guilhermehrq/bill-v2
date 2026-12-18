import { date, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bankConnections } from "./bank-connections";
import { importSourceType, importTargetType } from "./_enums";
import { tenantColumns } from "./_shared";

export const importMappings = pgTable(
  "import_mappings",
  {
    ...tenantColumns,
    source: text().notNull(),
    sourceType: importSourceType("source_type").notNull(),
    sourceValue: text("source_value").notNull(),
    targetType: importTargetType("target_type").notNull(),
    targetId: uuid("target_id"),
    connectionId: uuid("connection_id").references(() => bankConnections.id, {
      onDelete: "set null",
    }),
    cutoffDate: date("cutoff_date"),
    externalLabel: text("external_label"),
  },
  (t) => [
    uniqueIndex("uq_import_mappings_user_source_value").on(
      t.userId,
      t.source,
      t.sourceType,
      t.sourceValue,
    ),
  ],
);
