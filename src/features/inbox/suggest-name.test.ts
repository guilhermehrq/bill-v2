import { describe, expect, it } from "vitest";
import { suggestName, type SuggestDeps } from "./suggest-name";

const U = "u1";
const ACC = "acc-1";

function deps(over: Partial<SuggestDeps> = {}): SuggestDeps {
  return {
    loadRules: async () => [],
    loadResolvedByKey: async () => [],
    loadManualHistory: async () => [],
    loadCategoryMapping: async () => null,
    ...over,
  };
}

const entry = (over: Partial<Parameters<typeof suggestName>[0]["entry"]> = {}) => ({
  merchantKey: "ifood",
  descriptionRaw: "PG *IFOOD 88231",
  accountId: ACC as string | null,
  creditCardId: null as string | null,
  pluggyCategory: null as string | null,
  ...over,
});

const run = (e: ReturnType<typeof entry>, d: SuggestDeps) =>
  suggestName({ userId: U, entry: e, deps: d });

describe("suggestName", () => {
  it("regra exact vence contains e informa a origem", async () => {
    const r = await run(
      entry(),
      deps({
        loadRules: async () => [
          {
            matchKey: "food",
            matchType: "contains",
            displayName: "Comida",
            categoryId: "c-comida",
            appliesTo: "any",
          },
          {
            matchKey: "ifood",
            matchType: "exact",
            displayName: "Delivery",
            categoryId: "c-del",
            appliesTo: "any",
          },
        ],
      }),
    );
    expect(r).toEqual({
      name: "Delivery",
      categoryId: "c-del",
      confidence: "high",
      origin: "regra: ifood → Delivery",
    });
  });

  it("regra de outra conta (appliesTo diferente do destino) é ignorada", async () => {
    const r = await run(
      entry(),
      deps({
        loadRules: async () => [
          {
            matchKey: "ifood",
            matchType: "exact",
            displayName: "X",
            categoryId: null,
            appliesTo: "outra-conta",
          },
        ],
      }),
    );
    expect(r.origin).not.toContain("regra");
  });

  it("regra que vale para a conta do destino é aplicada", async () => {
    const r = await run(
      entry(),
      deps({
        loadRules: async () => [
          {
            matchKey: "ifood",
            matchType: "exact",
            displayName: "Do cartão",
            categoryId: null,
            appliesTo: ACC,
          },
        ],
      }),
    );
    expect(r.name).toBe("Do cartão");
  });

  it("duas resoluções concordando → alta; uma → média", async () => {
    const hist = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        name: "iFood",
        categoryId: "c-del",
        resolvedAt: new Date(2026, 10, 1 + i),
      }));
    const two = await run(entry(), deps({ loadResolvedByKey: async () => hist(2) }));
    expect(two).toMatchObject({
      name: "iFood",
      categoryId: "c-del",
      confidence: "high",
      origin: "como nas últimas 2 vezes",
    });
    const one = await run(entry(), deps({ loadResolvedByKey: async () => hist(1) }));
    expect(one.confidence).toBe("medium");
  });

  it("empate de frequência pega a resolução mais recente", async () => {
    const r = await run(
      entry(),
      deps({
        loadResolvedByKey: async () => [
          { name: "Velho", categoryId: "a", resolvedAt: new Date(2026, 0, 1) },
          { name: "Novo", categoryId: "b", resolvedAt: new Date(2026, 5, 1) },
        ],
      }),
    );
    expect(r.name).toBe("Novo");
  });

  const hist = [{ description: "Uber Eats", categoryId: "c-del" }];
  it.each([
    [0.65, "medium"],
    [0.5, "low"],
  ] as const)("trigrama %s → %s e aponta o parecido", async (sim, conf) => {
    const r = await suggestName({
      userId: U,
      entry: entry({ merchantKey: "uber eats" }),
      deps: { ...deps({ loadManualHistory: async () => hist }), similarity: () => sim },
    });
    expect(r).toMatchObject({
      name: "Uber Eats",
      categoryId: "c-del",
      confidence: conf,
      origin: "parecido com 'Uber Eats'",
    });
  });

  it("trigrama 0,3 cai para o nível seguinte", async () => {
    const r = await suggestName({
      userId: U,
      entry: entry({ pluggyCategory: "Food" }),
      deps: {
        ...deps({ loadManualHistory: async () => hist, loadCategoryMapping: async () => "c-food" }),
        similarity: () => 0.3,
      },
    });
    expect(r).toMatchObject({ categoryId: "c-food", confidence: "low" });
    expect(r.origin).toContain("categoria do banco");
  });

  it("categoria do Pluggy sem mapeamento é ignorada", async () => {
    const r = await run(entry({ pluggyCategory: "Food" }), deps());
    expect(r.categoryId).toBeNull();
    expect(r.origin).not.toContain("categoria do banco");
  });

  it("sem nada: nome com iniciais maiúsculas, categoria nula, baixa e origem preenchida", async () => {
    const r = await run(
      entry({ merchantKey: "padaria sao jose", descriptionRaw: "COMPRA PADARIA SAO JOSE" }),
      deps(),
    );
    expect(r).toMatchObject({ name: "Padaria Sao Jose", categoryId: null, confidence: "low" });
    expect(r.origin.length).toBeGreaterThan(0);
  });

  it("chave vazia usa a descrição bruta", async () => {
    const r = await run(entry({ merchantKey: "", descriptionRaw: "TED" }), deps());
    expect(r.name).toBe("Ted");
  });
});
