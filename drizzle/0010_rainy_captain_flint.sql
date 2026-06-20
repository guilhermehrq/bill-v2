CREATE TABLE "transaction_category_splits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"category_id" uuid,
	"amount_cents" bigint NOT NULL,
	CONSTRAINT "uq_tcs_transaction_category" UNIQUE("transaction_id","category_id"),
	CONSTRAINT "chk_tcs_amount_positive" CHECK ("transaction_category_splits"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "transaction_category_splits" ADD CONSTRAINT "transaction_category_splits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_category_splits" ADD CONSTRAINT "transaction_category_splits_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_category_splits" ADD CONSTRAINT "transaction_category_splits_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_tcs_transaction" ON "transaction_category_splits" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "idx_tcs_category" ON "transaction_category_splits" USING btree ("category_id");
--> statement-breakpoint
-- RLS + tenant default (mirror of transactions)
ALTER TABLE transaction_category_splits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON transaction_category_splits TO authenticated;
--> statement-breakpoint
CREATE POLICY "transaction_category_splits_owner_all" ON transaction_category_splits
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE transaction_category_splits ALTER COLUMN user_id SET DEFAULT auth.uid();
--> statement-breakpoint
-- Backfill: 1 split per existing non-transfer transaction (carries full amount,
-- including category_id NULL for "sem categoria").
INSERT INTO transaction_category_splits (user_id, transaction_id, category_id, amount_cents)
SELECT user_id, id, category_id, amount_cents
FROM transactions
WHERE type <> 'transfer';