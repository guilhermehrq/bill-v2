CREATE INDEX "idx_bank_entries_resolved_tx" ON "bank_entries" USING btree ("resolved_transaction_id");--> statement-breakpoint
-- Tabelas só do servidor: o Supabase concede tudo a anon/authenticated por padrão em tabelas
-- novas. O RLS sem política já nega o acesso; o REVOKE tira a dependência de ninguém criar uma.
REVOKE ALL ON "bank_connections" FROM anon, authenticated;--> statement-breakpoint
REVOKE ALL ON "bank_entries" FROM anon, authenticated;
