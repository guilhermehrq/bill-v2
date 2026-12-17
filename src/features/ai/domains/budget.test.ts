import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalItem } from "./types";

const U = "11111111-1111-4111-8111-111111111111";
const CAT = "66666666-6666-4666-8666-666666666666";
const INCOME_CAT = "66666666-6666-4666-8666-666666666777";
const FOREIGN = "66666666-6666-4666-8666-666666666999";

const loadAmount = vi.fn();
const countBudgets = vi.fn();
const catOptions = vi.fn();
const upsert = vi.fn();
const copy = vi.fn();

vi.mock("../planning-queries", () => ({
  loadBudgetAmount: (...a: unknown[]) => loadAmount(...a),
  countBudgets: (...a: unknown[]) => countBudgets(...a),
}));
vi.mock("@/features/transactions/queries", () => ({
  listFormCategoryOptions: (...a: unknown[]) => catOptions(...a),
}));
vi.mock("@/features/budgets/actions", () => ({
  upsertBudgetAction: (...a: unknown[]) => upsert(...a),
  copyBudgetsFromMonthAction: (...a: unknown[]) => copy(...a),
}));

import { budgetDomain, budgetOperationSchema } from "./budget";

const ev = { reason: "r", evidence: "e" };
const set = (over: object = {}) => ({
  id: "s",
  type: "set" as const,
  categoryId: CAT,
  month: "2027-01-01",
  amountCents: 80000,
  ...ev,
  ...over,
});
const copyOp = (over: object = {}) => ({
  id: "c",
  type: "copy" as const,
  fromMonth: "2026-12-01",
  toMonth: "2027-01-01",
  ...ev,
  ...over,
});

const build = (ops: unknown[]) => budgetDomain.build(U, {}, ops as never);

beforeEach(() => {
  for (const m of [loadAmount, countBudgets, catOptions, upsert, copy]) m.mockReset();
  catOptions.mockResolvedValue([
    { id: CAT, name: "Mercado", parentName: null, type: "expense" },
    { id: INCOME_CAT, name: "Salário", parentName: null, type: "income" },
  ]);
  loadAmount.mockResolvedValue(null);
  countBudgets.mockResolvedValue(3);
  upsert.mockResolvedValue({ ok: true, data: undefined });
  copy.mockResolvedValue({ ok: true, data: { copied: 3 } });
});

describe("budgetOperationSchema", () => {
  it("recusa mês que não existe (2027-13-01) e valor não positivo", () => {
    expect(budgetOperationSchema.safeParse(set({ month: "2027-13-01" })).success).toBe(false);
    expect(budgetOperationSchema.safeParse(set({ amountCents: 0 })).success).toBe(false);
    expect(budgetOperationSchema.safeParse(set()).success).toBe(true);
  });
});

describe("budgetDomain.build", () => {
  it("set válido vira item normal com 'orçado antes → depois' e ids únicos", async () => {
    loadAmount.mockResolvedValue(50000);
    const r = await build([set(), set({ id: "s" })]);
    expect(r.items).toHaveLength(2);
    expect(new Set(r.items.map((i) => i.id)).size).toBe(2);
    expect(r.items[0]).toMatchObject({ domain: "budget", risk: "normal", riskLabel: null });
    expect(r.items[0]?.before).toEqual({ amountCents: 50000 });
    expect(r.items[0]?.lines.join(" ")).toMatch(/Mercado.*500,00.*800,00/);
  });

  it("sem orçamento anterior a linha diz 'sem orçamento'", async () => {
    const r = await build([set()]);
    expect(r.items[0]?.before).toEqual({ amountCents: null });
    expect(r.items[0]?.lines.join(" ")).toMatch(/sem orçamento/i);
  });

  it("categoria de outro usuário ou de receita é descartada com nota", async () => {
    const a = await build([set({ categoryId: FOREIGN })]);
    expect(a.items).toEqual([]);
    expect(a.notes.join(" ")).toMatch(/categoria/i);
    const b = await build([set({ categoryId: INCOME_CAT })]);
    expect(b.items).toEqual([]);
  });

  it("copy gera item com contagem e deixa claro que o que já existe fica", async () => {
    const r = await build([copyOp()]);
    expect(r.items[0]?.lines.join(" ")).toMatch(/12\/2026.*01\/2027.*3 na origem/);
    expect(r.items[0]?.lines.join(" ")).toMatch(/já existem.*ficam/i);
  });

  it("copy do mês sem orçamento ou para o mesmo mês é descartado", async () => {
    countBudgets.mockResolvedValue(0);
    expect((await build([copyOp()])).items).toEqual([]);
    countBudgets.mockResolvedValue(3);
    expect((await build([copyOp({ toMonth: "2026-12-01" })])).items).toEqual([]);
  });
});

describe("budgetDomain.apply", () => {
  const item = (op: unknown, before: unknown): ProposalItem =>
    ({ id: "item-1", domain: "budget", risk: "normal", op, before }) as ProposalItem;

  it("set chama upsertBudgetAction com os mesmos valores", async () => {
    loadAmount.mockResolvedValue(50000);
    const r = await budgetDomain.apply(U, item(set(), { amountCents: 50000 }), false);
    expect(r).toEqual({ ok: true });
    expect(upsert).toHaveBeenCalledWith({
      categoryId: CAT,
      month: "2027-01-01",
      amountCents: 80000,
    });
  });

  it("set com orçamento atual diferente do before não chama a ação", async () => {
    loadAmount.mockResolvedValue(70000);
    const r = await budgetDomain.apply(U, item(set(), { amountCents: 50000 }), false);
    expect(r).toEqual({ ok: false, error: "O orçamento mudou desde a análise" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("copy chama copyBudgetsFromMonthAction; origem mudada não chama", async () => {
    const ok = await budgetDomain.apply(U, item(copyOp(), { fromCount: 3 }), false);
    expect(ok.ok).toBe(true);
    expect(copy).toHaveBeenCalledWith({ fromMonth: "2026-12-01", toMonth: "2027-01-01" });
    copy.mockClear();
    countBudgets.mockResolvedValue(2);
    const bad = await budgetDomain.apply(U, item(copyOp(), { fromCount: 3 }), false);
    expect(bad.ok).toBe(false);
    expect(copy).not.toHaveBeenCalled();
  });

  it("erro da ação volta como falha do item", async () => {
    upsert.mockResolvedValue({ ok: false, error: "Dados inválidos" });
    const r = await budgetDomain.apply(U, item(set(), { amountCents: null }), false);
    expect(r).toEqual({ ok: false, error: "Dados inválidos" });
  });

  it("copy antes de set na mesma proposta: os sets vêm primeiro no cartão", async () => {
    const r = await build([copyOp(), set()]);
    expect(r.items.map((i) => i.title)).toEqual(["Definir orçamento", "Copiar orçamentos"]);
  });

  it("copy aceita origem que ganhou orçamentos (set da mesma proposta) mas não que perdeu", async () => {
    countBudgets.mockResolvedValue(4);
    const ok = await budgetDomain.apply(U, item(copyOp(), { fromCount: 3 }), false);
    expect(ok.ok).toBe(true);
  });
});
