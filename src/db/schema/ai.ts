import { date, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { tenantColumns } from "./_shared";

// Propostas geradas pela IA, aguardando aprovação do usuário (expiram em 24 h).
export const aiProposals = pgTable("ai_proposals", {
  ...tenantColumns,
  kind: text("kind").notNull(),
  payload: jsonb("payload").notNull(),
  // pending | applied | expired | discarded
  status: text("status").default("pending").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

// Contador diário de uso da IA, por usuário e tipo (pdf | chat).
export const aiUsage = pgTable(
  "ai_usage",
  {
    ...tenantColumns,
    day: date("day").notNull(),
    kind: text("kind").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (t) => [uniqueIndex("uq_ai_usage_user_day_kind").on(t.userId, t.day, t.kind)],
);
