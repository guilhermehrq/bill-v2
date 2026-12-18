import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { categories } from "./categories";
import { tenantColumns } from "./_shared";

// Regras "aplicar sempre": descrição do banco -> nome e categoria do Bill.
export const descriptionRules = pgTable(
  "description_rules",
  {
    ...tenantColumns,
    matchKey: text("match_key").notNull(),
    // exact | contains
    matchType: text("match_type").notNull(),
    displayName: text("display_name").notNull(),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    // any | account | card
    appliesTo: text("applies_to").default("any").notNull(),
    hits: integer().default(0).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("uq_description_rules_user_key_type_scope").on(
      t.userId,
      t.matchKey,
      t.matchType,
      t.appliesTo,
    ),
    check("chk_description_rules_match_type", sql`${t.matchType} IN ('exact', 'contains')`),
    check("chk_description_rules_applies_to", sql`${t.appliesTo} IN ('any', 'account', 'card')`),
  ],
);

export type DescriptionRuleRow = typeof descriptionRules.$inferSelect;
