CREATE TABLE "bank_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text DEFAULT 'pluggy' NOT NULL,
	"external_item_id" text NOT NULL,
	"institution_name" text NOT NULL,
	"institution_logo_url" text,
	"consent_expires_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_sync_import_id" uuid,
	"last_error" text,
	CONSTRAINT "chk_bank_connections_status" CHECK ("bank_connections"."status" IN ('active', 'expired', 'error'))
);
--> statement-breakpoint
CREATE TABLE "bank_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"connection_id" uuid NOT NULL,
	"mapping_id" uuid,
	"external_id" text NOT NULL,
	"provider_id" text,
	"fingerprint" text NOT NULL,
	"account_id" uuid,
	"credit_card_id" uuid,
	"date" date NOT NULL,
	"purchase_date" date,
	"effective_date" date NOT NULL,
	"amount_cents" bigint NOT NULL,
	"direction" text NOT NULL,
	"description_raw" text NOT NULL,
	"merchant_key" text NOT NULL,
	"installment_number" smallint,
	"installment_total" smallint,
	"bank_status" text NOT NULL,
	"raw" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"suggestion" jsonb,
	"resolved_transaction_id" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" jsonb,
	"pair_entry_id" uuid,
	"change_before" jsonb,
	"change_after" jsonb,
	"previous_status" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"missing_count" integer DEFAULT 0 NOT NULL,
	"last_payload_hash" text NOT NULL,
	"superseded_by_id" uuid,
	CONSTRAINT "chk_bank_entries_amount_positive" CHECK ("bank_entries"."amount_cents" > 0),
	CONSTRAINT "chk_bank_entries_either_account_or_card" CHECK (("bank_entries"."account_id" IS NOT NULL) <> ("bank_entries"."credit_card_id" IS NOT NULL)),
	CONSTRAINT "chk_bank_entries_direction" CHECK ("bank_entries"."direction" IN ('in', 'out')),
	CONSTRAINT "chk_bank_entries_bank_status" CHECK ("bank_entries"."bank_status" IN ('PENDING', 'POSTED')),
	CONSTRAINT "chk_bank_entries_status" CHECK ("bank_entries"."status" IN ('pending', 'resolving', 'linked', 'created', 'ignored', 'changed', 'missing', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "description_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"match_key" text NOT NULL,
	"match_type" text NOT NULL,
	"display_name" text NOT NULL,
	"category_id" uuid,
	"applies_to" text DEFAULT 'any' NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "chk_description_rules_match_type" CHECK ("description_rules"."match_type" IN ('exact', 'contains')),
	CONSTRAINT "chk_description_rules_applies_to" CHECK ("description_rules"."applies_to" IN ('any', 'account', 'card'))
);
--> statement-breakpoint
DROP INDEX "idx_transactions_source_external";--> statement-breakpoint
ALTER TABLE "import_mappings" ADD COLUMN "connection_id" uuid;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD COLUMN "cutoff_date" date;--> statement-breakpoint
ALTER TABLE "import_mappings" ADD COLUMN "external_label" text;--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_connection_id_bank_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."bank_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_mapping_id_import_mappings_id_fk" FOREIGN KEY ("mapping_id") REFERENCES "public"."import_mappings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_credit_card_id_credit_cards_id_fk" FOREIGN KEY ("credit_card_id") REFERENCES "public"."credit_cards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_entries" ADD CONSTRAINT "bank_entries_resolved_transaction_id_transactions_id_fk" FOREIGN KEY ("resolved_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "description_rules" ADD CONSTRAINT "description_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "description_rules" ADD CONSTRAINT "description_rules_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bank_connections_user_item" ON "bank_connections" USING btree ("user_id","external_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bank_entries_conn_external" ON "bank_entries" USING btree ("user_id","connection_id","external_id");--> statement-breakpoint
CREATE INDEX "idx_bank_entries_user_status_date" ON "bank_entries" USING btree ("user_id","status","date");--> statement-breakpoint
CREATE INDEX "idx_bank_entries_fingerprint" ON "bank_entries" USING btree ("user_id","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_description_rules_user_key_type_scope" ON "description_rules" USING btree ("user_id","match_key","match_type","applies_to");--> statement-breakpoint
ALTER TABLE "import_mappings" ADD CONSTRAINT "import_mappings_connection_id_bank_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."bank_connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_transactions_user_source_external" ON "transactions" USING btree ("user_id","source_external_id") WHERE "transactions"."source_external_id" IS NOT NULL;--> statement-breakpoint

-- RLS (padrão de 0002) e DEFAULT auth.uid() (padrão de 0003).
-- bank_connections e bank_entries: RLS ligado e NENHUMA política nem GRANT para
-- `authenticated`. Só o servidor (Drizzle, papel dono) lê e grava; `raw` e o estado
-- das conexões nunca chegam ao navegador.
ALTER TABLE "bank_connections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bank_entries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "description_rules" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "description_rules" TO authenticated;
--> statement-breakpoint
CREATE POLICY "description_rules_owner_all" ON "description_rules"
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE "description_rules" ALTER COLUMN user_id SET DEFAULT auth.uid();
