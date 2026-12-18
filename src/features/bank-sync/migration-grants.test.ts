// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(process.cwd(), "drizzle");
const file = readdirSync(dir).find(
  (f) => f.endsWith(".sql") && readFileSync(join(dir, f), "utf8").includes("bank_entries"),
);
const sql = file ? readFileSync(join(dir, file), "utf8") : "";

describe("migration da caixa de entrada", () => {
  it("existe um arquivo de migration com bank_entries", () => {
    expect(file).toBeDefined();
  });

  it("não dá GRANT de bank_entries nem bank_connections ao authenticated", () => {
    expect(sql).not.toMatch(/GRANT[^;]*ON\s+"?bank_entries"?\s+TO\s+authenticated/i);
    expect(sql).not.toMatch(/GRANT[^;]*ON\s+"?bank_connections"?\s+TO\s+authenticated/i);
  });

  it("liga RLS nas duas tabelas do banco", () => {
    expect(sql).toMatch(/ALTER TABLE "bank_entries" ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/ALTER TABLE "bank_connections" ENABLE ROW LEVEL SECURITY/);
  });

  it("description_rules tem GRANT, política do dono e auth.uid() padrão", () => {
    expect(sql).toMatch(
      /GRANT SELECT, INSERT, UPDATE, DELETE ON "description_rules" TO authenticated/,
    );
    expect(sql).toMatch(
      /CREATE POLICY "description_rules_owner_all" ON "description_rules"\s+FOR ALL/,
    );
    expect(sql).toMatch(
      /ALTER TABLE "description_rules" ALTER COLUMN user_id SET DEFAULT auth\.uid\(\)/,
    );
  });

  it("cria o índice único parcial de source_external_id", () => {
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX "uq_transactions_user_source_external"[^;]*WHERE[^;]*"source_external_id" IS NOT NULL/s,
    );
  });
});
