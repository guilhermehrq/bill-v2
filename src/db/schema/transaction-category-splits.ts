import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, unique, uuid } from "drizzle-orm/pg-core";
import { categories } from "./categories";
import { transactions } from "./transactions";
import { tenantColumns } from "./_shared";

export const transactionCategorySplits = pgTable(
  "transaction_category_splits",
  {
    ...tenantColumns,
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    check("chk_tcs_amount_positive", sql`${t.amountCents} > 0`),
    unique("uq_tcs_transaction_category").on(t.transactionId, t.categoryId),
    index("idx_tcs_transaction").on(t.transactionId),
    index("idx_tcs_category").on(t.categoryId),
  ],
);
