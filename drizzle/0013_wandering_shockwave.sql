CREATE TABLE "ai_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_proposals" ADD CONSTRAINT "ai_proposals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage" ADD CONSTRAINT "ai_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_ai_usage_user_day_kind" ON "ai_usage" USING btree ("user_id","day","kind");--> statement-breakpoint

-- RLS (padrão de 0002) e DEFAULT auth.uid() (padrão de 0003).
-- Só leitura para o usuário: propostas e cota são escritas pelo servidor (Drizzle),
-- senão o usuário poderia zerar a cota ou reescrever uma proposta.
ALTER TABLE "ai_proposals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "ai_proposals" TO authenticated;
--> statement-breakpoint
CREATE POLICY "ai_proposals_owner_select" ON "ai_proposals"
  FOR SELECT
  USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE "ai_proposals" ALTER COLUMN user_id SET DEFAULT auth.uid();
--> statement-breakpoint
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "ai_usage" TO authenticated;
--> statement-breakpoint
CREATE POLICY "ai_usage_owner_select" ON "ai_usage"
  FOR SELECT
  USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE "ai_usage" ALTER COLUMN user_id SET DEFAULT auth.uid();
