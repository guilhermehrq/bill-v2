import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalItem } from "./types";

const U = "11111111-1111-4111-8111-111111111111";
const G = "88888888-8888-4888-8888-888888888881";

const loadGoal = vi.fn();
const contribute = vi.fn();

vi.mock("../planning-queries", () => ({ loadGoal: (...a: unknown[]) => loadGoal(...a) }));
vi.mock("@/features/goals/actions", () => ({
  contributeGoalAction: (...a: unknown[]) => contribute(...a),
}));

import { goalDomain } from "./goal";

const op = (over: object = {}) => ({
  id: "g",
  type: "contribute" as const,
  goalId: G,
  amountCents: 20000,
  reason: "r",
  evidence: "e",
  ...over,
});
const goal = (over: object = {}) => ({
  id: G,
  name: "Viagem",
  currentCents: 100000,
  targetCents: 500000,
  accountId: null,
  archived: false,
  ...over,
});
const build = (ops: unknown[]) => goalDomain.build(U, {}, ops as never);

beforeEach(() => {
  loadGoal.mockReset();
  contribute.mockReset();
  loadGoal.mockResolvedValue(goal());
  contribute.mockResolvedValue({ ok: true, data: undefined });
});

describe("goalDomain.build", () => {
  it("aporte em meta manual vira item normal com antes → depois e before = currentCents", async () => {
    const r = await build([op(), op()]);
    expect(r.items).toHaveLength(2);
    expect(new Set(r.items.map((i) => i.id)).size).toBe(2);
    expect(r.items[0]).toMatchObject({ domain: "goal", risk: "normal", action: "update" });
    expect(r.items[0]?.before).toEqual({ currentCents: 100000 });
    expect(r.items[0]?.lines.join(" ")).toMatch(/Viagem.*1\.000,00.*1\.200,00/);
  });

  it("meta de outro usuário (não encontrada) é descartada com nota", async () => {
    loadGoal.mockResolvedValue(null);
    const r = await build([op()]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/meta/i);
  });

  it("meta vinculada a conta é descartada com a explicação do saldo", async () => {
    loadGoal.mockResolvedValue(goal({ accountId: "x" }));
    const r = await build([op()]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/saldo/i);
  });

  it("meta arquivada é descartada", async () => {
    loadGoal.mockResolvedValue(goal({ archived: true }));
    expect((await build([op()])).items).toEqual([]);
  });
});

describe("goalDomain.apply", () => {
  const item = (before: unknown): ProposalItem =>
    ({ id: "item-1", domain: "goal", risk: "normal", op: op(), before }) as ProposalItem;

  it("chama contributeGoalAction com meta e valor", async () => {
    const r = await goalDomain.apply(U, item({ currentCents: 100000 }), false);
    expect(r).toEqual({ ok: true });
    expect(contribute).toHaveBeenCalledWith({ goalId: G, amountCents: 20000 });
  });

  it("currentCents diferente do before não chama a ação", async () => {
    loadGoal.mockResolvedValue(goal({ currentCents: 130000 }));
    const r = await goalDomain.apply(U, item({ currentCents: 100000 }), false);
    expect(r).toEqual({ ok: false, error: "A meta mudou desde a análise" });
    expect(contribute).not.toHaveBeenCalled();
  });

  it("meta que passou a ser vinculada a conta não recebe aporte", async () => {
    loadGoal.mockResolvedValue(goal({ accountId: "x" }));
    const r = await goalDomain.apply(U, item({ currentCents: 100000 }), false);
    expect(r.ok).toBe(false);
    expect(contribute).not.toHaveBeenCalled();
  });
});
