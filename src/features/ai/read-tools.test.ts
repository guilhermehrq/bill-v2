import { beforeEach, describe, expect, it, vi } from "vitest";

const search = vi.fn();
vi.mock("@/features/transactions/list-queries", () => ({
  searchTransactions: (...a: unknown[]) => search(...a),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  getInvoiceByMonth: vi.fn(async () => null),
  listInvoicesForCard: vi.fn(async () => []),
}));

const listCards = vi.fn();
const listAccounts = vi.fn();
const listCategories = vi.fn();
const budgetsOverview = vi.fn();
vi.mock("@/features/cards/queries", () => ({
  listFormCardOptions: (...a: unknown[]) => listCards(...a),
}));
vi.mock("@/features/transactions/queries", () => ({
  listFormAccountOptions: (...a: unknown[]) => listAccounts(...a),
  listFormCategoryOptions: (...a: unknown[]) => listCategories(...a),
}));
vi.mock("@/features/budgets/queries", () => ({
  loadBudgetsOverview: (...a: unknown[]) => budgetsOverview(...a),
}));
const listRec = vi.fn();
const listGoalsMock = vi.fn();
vi.mock("@/features/goals/queries", () => ({
  listGoals: (...a: unknown[]) => listGoalsMock(...a),
}));
vi.mock("@/features/recurrences/queries", () => ({
  listRecurrences: (...a: unknown[]) => listRec(...a),
}));
vi.mock("@/features/settings/queries", () => ({
  getUserSettings: async () => ({ creditCardReportMode: "invoice_due_date" }),
}));

import { buildReadTools } from "./read-tools";

type Exec = (input: unknown, opts?: unknown) => Promise<unknown>;
const run = (tools: Record<string, unknown>, name: string, input: unknown) =>
  (tools[name] as { execute: Exec }).execute(input, {});

const item = (
  id: string,
  amountCents: number,
  cats: { id: string | null; name: string; amountCents: number }[],
) => ({
  id,
  description: id,
  amountCents,
  type: "expense" as const,
  date: "2026-11-05",
  installmentNumber: null,
  installmentTotal: null,
  categories: cats.map((c) => ({
    ...c,
    color: null,
    icon: null,
    parentName: null,
    parentColor: null,
    parentIcon: null,
  })),
});

describe("buildReadTools", () => {
  beforeEach(() => search.mockReset());

  it("buscarTransacoes usa o userId da closure e limita a 100", async () => {
    search.mockImplementation(async () => ({
      items: Array.from({ length: 50 }, (_, i) => item(`t${i}`, 100, [])),
      hasMore: true,
      total: 9999,
    }));
    const tools = buildReadTools("dono");
    const out = (await run(tools, "buscarTransacoes", {
      userId: "invasor",
      limit: 5000,
    })) as { transacoes: unknown[] };
    expect(out.transacoes.length).toBeLessThanOrEqual(100);
    expect(search.mock.calls.length).toBeGreaterThan(0);
    expect(search.mock.calls.every((c) => c[0] === "dono")).toBe(true);
  });

  it("totaisPorCategoria soma por categoria e fecha com o total", async () => {
    search.mockResolvedValue({
      items: [
        item("a", 1000, [{ id: "c1", name: "Mercado", amountCents: 1000 }]),
        item("b", 3000, [
          { id: "c1", name: "Mercado", amountCents: 1000 },
          { id: "c2", name: "Lazer", amountCents: 2000 },
        ]),
        item("c", 500, []),
      ],
      hasMore: false,
      total: 3,
    });
    const out = (await run(buildReadTools("dono"), "totaisPorCategoria", {
      invoiceId: "inv",
    })) as { totalCents: number; categorias: { nome: string; totalCents: number }[] };
    expect(out.totalCents).toBe(4500);
    expect(out.categorias.find((c) => c.nome === "Mercado")?.totalCents).toBe(2000);
    expect(out.categorias.find((c) => c.nome === "Lazer")?.totalCents).toBe(2000);
    expect(out.categorias.reduce((a, c) => a + c.totalCents, 0)).toBe(4500);
    expect(search.mock.calls[0]?.[1]).toMatchObject({ invoiceIds: ["inv"] });
  });

  it("listarCartoes, listarContas e listarCategorias só expõem os campos listados", async () => {
    listCards.mockResolvedValue([{ id: "c1", name: "Itaú Black", color: "#000" }]);
    listAccounts.mockResolvedValue([{ id: "a1", name: "Conta Itaú", color: "#111" }]);
    listCategories.mockResolvedValue([
      {
        id: "k1",
        name: "Mercado",
        type: "expense",
        parentName: "Alimentação",
        color: "#222",
        icon: "x",
        parentColor: null,
        parentIcon: null,
      },
    ]);
    const tools = buildReadTools("dono");
    expect(await run(tools, "listarCartoes", {})).toEqual({
      cartoes: [{ id: "c1", nome: "Itaú Black" }],
    });
    expect(await run(tools, "listarContas", {})).toEqual({
      contas: [{ id: "a1", nome: "Conta Itaú" }],
    });
    expect(await run(tools, "listarCategorias", {})).toEqual({
      categorias: [{ id: "k1", nome: "Mercado", tipo: "expense", pai: "Alimentação" }],
    });
    expect(listCards).toHaveBeenCalledWith("dono");
    expect(listAccounts).toHaveBeenCalledWith("dono");
    expect(listCategories).toHaveBeenCalledWith("dono");
  });

  it("orcamentoDoMes normaliza AAAA-MM e usa o userId da closure", async () => {
    budgetsOverview.mockResolvedValue({
      budgets: [
        { categoryName: "Mercado", amountCents: 80000, spentCents: 50000 },
        { categoryName: "Lazer", amountCents: 20000, spentCents: 25000 },
      ],
      totalBudgetedCents: 100000,
      totalSpentCents: 75000,
    });
    const tools = buildReadTools("dono");
    const out = await run(tools, "orcamentoDoMes", { mes: "2026-12", userId: "invasor" });
    expect(budgetsOverview.mock.calls[0]?.[0]).toBe("dono");
    expect(budgetsOverview.mock.calls[0]?.[1]).toBe("2026-12-01");
    expect(out).toEqual({
      itens: [
        { nome: "Mercado", orcadoCents: 80000, gastoCents: 50000 },
        { nome: "Lazer", orcadoCents: 20000, gastoCents: 25000 },
      ],
      totalOrcadoCents: 100000,
      totalGastoCents: 75000,
    });
  });

  it("totaisPorPeriodo soma por categoria, ignora transferências e fecha com o total", async () => {
    search.mockResolvedValue({
      items: [
        item("t1", 1000, [{ id: "k1", name: "Mercado", amountCents: 1000 }]),
        { ...item("t2", 400, [{ id: "k2", name: "Salário", amountCents: 400 }]), type: "income" },
        { ...item("t3", 9999, []), type: "transfer" },
      ],
      hasMore: false,
      total: 3,
    });
    const tools = buildReadTools("dono");
    const out = (await run(tools, "totaisPorPeriodo", {
      from: "2026-11-01",
      to: "2026-11-30",
    })) as {
      totalCents: number;
      categorias: { nome: string; totalCents: number }[];
      truncado: boolean;
    };
    expect(out.totalCents).toBe(600);
    expect(out.categorias).toEqual([
      { nome: "Mercado", totalCents: 1000 },
      { nome: "Salário", totalCents: -400 },
    ]);
    expect(out.categorias.reduce((a, c) => a + c.totalCents, 0)).toBe(out.totalCents);
    expect(out.truncado).toBe(false);
    expect(search.mock.calls.every((c) => c[0] === "dono")).toBe(true);
  });

  it("totaisPorPeriodo marca truncado acima de 2500 lançamentos", async () => {
    search.mockImplementation(async () => ({
      items: Array.from({ length: 100 }, (_, i) => item(`t${i}`, 100, [])),
      hasMore: true,
      total: 99999,
    }));
    const tools = buildReadTools("dono");
    const out = (await run(tools, "totaisPorPeriodo", {
      from: "2026-01-01",
      to: "2026-12-31",
    })) as { totalCents: number; truncado: boolean };
    expect(out.truncado).toBe(true);
    expect(out.totalCents).toBe(2500 * 100);
  });

  it("listarRecorrencias expõe só os campos combinados e usa o userId da closure", async () => {
    listRec.mockResolvedValue([
      {
        id: "r1",
        description: "Netflix",
        amountCents: 5590,
        type: "expense",
        frequency: "monthly",
        active: true,
        accountId: "a-secreto",
        accountName: "Conta X",
        categoryName: "Assinaturas",
        startDate: "2026-01-01",
      },
    ]);
    const out = await run(buildReadTools("dono"), "listarRecorrencias", { userId: "invasor" });
    expect(listRec).toHaveBeenCalledWith("dono");
    expect(out).toEqual({
      recorrencias: [
        {
          id: "r1",
          descricao: "Netflix",
          valorCents: 5590,
          tipo: "expense",
          frequencia: "monthly",
          ativa: true,
        },
      ],
    });
  });

  it("listarMetas expõe id, nome, progresso e se aceita aporte, com o userId da closure", async () => {
    listGoalsMock.mockResolvedValue([
      {
        id: "g1",
        name: "Viagem",
        currentCents: 1000,
        targetCents: 5000,
        accountId: null,
        accountName: null,
        archived: false,
        color: "#fff",
        icon: "x",
      },
      {
        id: "g2",
        name: "Reserva",
        currentCents: 0,
        targetCents: 9000,
        accountId: "a1",
        accountName: "Conta",
        archived: false,
        color: null,
        icon: null,
      },
    ]);
    const out = await run(buildReadTools("dono"), "listarMetas", { userId: "invasor" });
    expect(listGoalsMock).toHaveBeenCalledWith("dono");
    expect(out).toEqual({
      metas: [
        {
          id: "g1",
          nome: "Viagem",
          atualCents: 1000,
          alvoCents: 5000,
          vinculadaConta: false,
          arquivada: false,
        },
        {
          id: "g2",
          nome: "Reserva",
          atualCents: 0,
          alvoCents: 9000,
          vinculadaConta: true,
          arquivada: false,
        },
      ],
    });
  });
});
