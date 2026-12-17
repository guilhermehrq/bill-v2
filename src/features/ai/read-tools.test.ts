import { beforeEach, describe, expect, it, vi } from "vitest";

const search = vi.fn();
vi.mock("@/features/transactions/list-queries", () => ({
  searchTransactions: (...a: unknown[]) => search(...a),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  getInvoiceByMonth: vi.fn(async () => null),
  listInvoicesForCard: vi.fn(async () => []),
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
});
