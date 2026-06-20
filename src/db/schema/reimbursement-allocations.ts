// src/db/schema/reimbursement-allocations.ts
import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { bigint, check, index, pgTable, unique, uuid } from "drizzle-orm/pg-core";
import { categories } from "./categories";
import { transactions } from "./transactions";
import { tenantColumns } from "./_shared";

export const reimbursementAllocations = pgTable(
  "reimbursement_allocations",
  {
    ...tenantColumns,
    reimbursementTransactionId: uuid("reimbursement_transaction_id")
      .notNull()
      .references((): AnyPgColumn => transactions.id, { onDelete: "cascade" }),
    expenseTransactionId: uuid("expense_transaction_id")
      .notNull()
      .references((): AnyPgColumn => transactions.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    check("chk_ra_amount_positive", sql`${t.amountCents} > 0`),
    unique("uq_ra_reimbursement_expense_category").on(
      t.reimbursementTransactionId,
      t.expenseTransactionId,
      t.categoryId,
    ),
    index("idx_ra_reimbursement").on(t.reimbursementTransactionId),
    index("idx_ra_expense").on(t.expenseTransactionId),
    index("idx_ra_category").on(t.categoryId),
  ],
);
