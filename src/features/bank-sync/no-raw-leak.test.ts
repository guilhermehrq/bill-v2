// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Teste de código: o payload bruto do banco (`raw`) e as credenciais nunca saem do servidor.
const ROOTS = ["src/features/bank-sync", "src/features/inbox"];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = ROOTS.flatMap(walk)
  .map((p) => p.replace(/\\/g, "/"))
  .filter((p) => /\.(ts|tsx)$/.test(p) && !/\.test\.(ts|tsx)$/.test(p));

const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("o payload bruto e as credenciais não vazam", () => {
  it("encontra os módulos a verificar", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("nenhum componente nem actions.ts lê a coluna `raw`", () => {
    const exposed = files.filter((p) => p.includes("/components/") || /actions\.ts$/.test(p));
    expect(exposed.length).toBeGreaterThan(5);
    const offenders = exposed.filter((p) =>
      /\bbankEntries\.raw\b|\braw\s*:\s*bankEntries|\.raw\b|\{\s*raw\b|[,\s]raw\s*[,}]\s*=|\bselect\([^)]*\braw\b/.test(
        code(p),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("o tipo que a tela recebe (InboxRow) não tem a chave `raw`", () => {
    const src = code("src/features/inbox/inbox-query.ts");
    const type = src.slice(
      src.indexOf("export type InboxRow"),
      src.indexOf("export function toInboxRow"),
    );
    expect(type.length).toBeGreaterThan(50);
    expect(type).not.toMatch(/\braw\b/);
  });

  it("nenhum console.* imprime segredo, chave ou payload bruto", () => {
    const offenders = files.filter((p) => {
      const calls = code(p).match(/console\.\w+\([^;]*\)/g) ?? [];
      return calls.some((c) =>
        /clientSecret|client_secret|apiKey|api_key|\braw\b|PLUGGY_CLIENT_SECRET/.test(c),
      );
    });
    expect(offenders).toEqual([]);
  });

  it("componentes não importam o cliente do Pluggy nem a configuração com credenciais", () => {
    const offenders = files
      .filter((p) => p.includes("/components/"))
      .filter((p) => /pluggy-client|getPluggyConfig|PLUGGY_CLIENT_SECRET/.test(code(p)));
    expect(offenders).toEqual([]);
  });
});
