// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  path.resolve(__dirname, "../../../drizzle/0013_wandering_shockwave.sql"),
  "utf8",
);

describe("migração 0013: tabelas de IA", () => {
  for (const table of ["ai_proposals", "ai_usage"]) {
    it(`${table}: usuário autenticado só pode ler (escrita é do servidor)`, () => {
      const grants = [
        ...sql.matchAll(new RegExp(`GRANT ([^;]+?) ON "${table}" TO authenticated`, "g")),
      ];
      expect(grants.length).toBeGreaterThan(0);
      for (const g of grants) expect(g[1]).toBe("SELECT");
    });

    it(`${table}: política de leitura restrita ao dono`, () => {
      expect(sql).toMatch(
        new RegExp(
          'CREATE POLICY "' + table + '_owner_select" ON "' + table + '"[ \\n]+FOR SELECT',
        ),
      );
      expect(sql).not.toMatch(new RegExp('ON "' + table + '"[ \\n]+FOR ALL'));
    });
  }
});
