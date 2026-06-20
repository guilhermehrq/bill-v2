CREATE TABLE "reimbursement_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reimbursement_transaction_id" uuid NOT NULL,
	"expense_transaction_id" uuid NOT NULL,
	"category_id" uuid,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "uq_ra_reimbursement_expense_category" UNIQUE("reimbursement_transaction_id","expense_transaction_id","category_id"),
	CONSTRAINT "chk_ra_amount_positive" CHECK ("reimbursement_allocations"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "reimbursement_allocations" ADD CONSTRAINT "reimbursement_allocations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursement_allocations" ADD CONSTRAINT "reimbursement_allocations_reimbursement_transaction_id_transactions_id_fk" FOREIGN KEY ("reimbursement_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursement_allocations" ADD CONSTRAINT "reimbursement_allocations_expense_transaction_id_transactions_id_fk" FOREIGN KEY ("expense_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursement_allocations" ADD CONSTRAINT "reimbursement_allocations_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_ra_reimbursement" ON "reimbursement_allocations" USING btree ("reimbursement_transaction_id");--> statement-breakpoint
CREATE INDEX "idx_ra_expense" ON "reimbursement_allocations" USING btree ("expense_transaction_id");--> statement-breakpoint
CREATE INDEX "idx_ra_category" ON "reimbursement_allocations" USING btree ("category_id");
--> statement-breakpoint
-- RLS + tenant default (mirror of transaction_category_splits)
ALTER TABLE reimbursement_allocations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON reimbursement_allocations TO authenticated;
--> statement-breakpoint
CREATE POLICY "reimbursement_allocations_owner_all" ON reimbursement_allocations
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE reimbursement_allocations ALTER COLUMN user_id SET DEFAULT auth.uid();