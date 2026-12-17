import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalItem } from "./types";

const U = "11111111-1111-4111-8111-111111111111";
const ACC = "22222222-2222-4222-8222-222222222222";
const CARD = "33333333-3333-4333-8333-333333333333";
const FOREIGN = "22222222-2222-4222-8222-222222222999";
const CAT = "66666666-6666-4666-8666-666666666666";
const INCOME_CAT = "66666666-6666-4666-8666-666666666777";
const REC = "99999999-9999-4999-8999-999999999991";

const loadRec = vi.fn();
const ownedCards = vi.fn();
const ownedAccounts = vi.fn();
const catOptions = vi.fn();
const createAction = vi.fn();
const updateAction = vi.fn();
const activeAction = vi.fn();

vi.mock("../planning-queries", () => ({
  loadRecurrence: (...a: unknown[]) => loadRec(...a),
  ownedCards: (...a: unknown[]) => ownedCards(...a),
}));
vi.mock("../account-queries", () => ({ ownedAccounts: (...a: unknown[]) => ownedAccounts(...a) }));
vi.mock("@/features/transactions/queries", () => ({
  listFormCategoryOptions: (...a: unknown[]) => catOptions(...a),
}));
vi.mock("@/features/recurrences/actions", () => ({
  createRecurrenceAction: (...a: unknown[]) => createAction(...a),
  updateRecurrenceAction: (...a: unknown[]) => updateAction(...a),
  setRecurrenceActiveAction: (...a: unknown[]) => activeAction(...a),
}));

import { recurrenceDomain, recurrenceOperationSchema } from "./recurrence";

const ev = { reason: "r", evidence: "e" };
const fields = (over: object = {}) => ({
  description: "Netflix",
  amountCents: 5590,
  type: "expense" as const,
  categoryId: CAT,
  accountId: ACC,
  frequency: "monthly" as const,
  interval: 1,
  dayOfMonth: 10,
  startDate: "2027-01-10",
  ...over,
});
const create = (over: object = {}) => ({
  id: "c",
  type: "create" as const,
  fields: fields(over),
  ...ev,
});
const update = (changes: object) => ({
  id: "u",
  type: "update" as const,
  recurrenceId: REC,
  changes,
  ...ev,
});
const setActive = (active: boolean) => ({
  id: "a",
  type: "setActive" as const,
  recurrenceId: REC,
  active,
  ...ev,
});
const current = (over: object = {}) => ({
  id: REC,
  frequency: "monthly",
  startDate: "2026-01-10",
  description: "Netflix",
  amountCents: 5590,
  endDate: null,
  dayOfMonth: 10,
  active: true,
  ...over,
});

const build = (ops: unknown[]) => recurrenceDomain.build(U, {}, ops as never);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
  for (const m of [
    loadRec,
    ownedCards,
    ownedAccounts,
    catOptions,
    createAction,
    updateAction,
    activeAction,
  ])
    m.mockReset();
  ownedAccounts.mockResolvedValue(new Map([[ACC, "Nubank"]]));
  ownedCards.mockResolvedValue(new Map([[CARD, "Itaú Black"]]));
  catOptions.mockResolvedValue([
    { id: CAT, name: "Assinaturas", parentName: null, type: "expense" },
    { id: INCOME_CAT, name: "Salário", parentName: null, type: "income" },
  ]);
  loadRec.mockResolvedValue(current());
  createAction.mockResolvedValue({ ok: true, data: { id: "n" } });
  updateAction.mockResolvedValue({ ok: true, data: undefined });
  activeAction.mockResolvedValue({ ok: true, data: undefined });
});

describe("recurrenceOperationSchema", () => {
  it("create com conta e cartão juntos (ou nenhum) é rejeitado", () => {
    expect(recurrenceOperationSchema.safeParse(create({ creditCardId: CARD })).success).toBe(false);
    expect(recurrenceOperationSchema.safeParse(create({ accountId: undefined })).success).toBe(
      false,
    );
    expect(recurrenceOperationSchema.safeParse(create()).success).toBe(true);
  });

  it("data que não existe é rejeitada", () => {
    expect(recurrenceOperationSchema.safeParse(create({ startDate: "2027-02-31" })).success).toBe(
      false,
    );
  });

  it("update sem nenhuma mudança é rejeitado", () => {
    expect(recurrenceOperationSchema.safeParse(update({})).success).toBe(false);
  });
});

describe("recurrenceDomain.build", () => {
  it("create válido gera item normal com linha legível e aviso de geração", async () => {
    const r = await build([create(), create()]);
    expect(r.items).toHaveLength(2);
    expect(new Set(r.items.map((i) => i.id)).size).toBe(2);
    expect(r.items[0]).toMatchObject({ domain: "recurrence", action: "create", risk: "normal" });
    const line = r.items[0]?.lines.join(" ") ?? "";
    expect(line).toMatch(/Netflix.*55,90.*mensal.*Nubank/);
    expect(line).toMatch(/30 dias/);
  });

  it("conta, cartão ou categoria de outro usuário descarta com nota", async () => {
    expect((await build([create({ accountId: FOREIGN })])).items).toEqual([]);
    expect((await build([create({ accountId: undefined, creditCardId: FOREIGN })])).items).toEqual(
      [],
    );
    const c = await build([create({ categoryId: "66666666-6666-4666-8666-666666666999" })]);
    expect(c.items).toEqual([]);
    expect(c.notes.join(" ")).toMatch(/categoria/i);
  });

  it("tipo da categoria diferente do tipo da recorrência é descartado", async () => {
    const r = await build([create({ categoryId: INCOME_CAT })]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/tipo/i);
  });

  it("create no cartão mostra o nome do cartão", async () => {
    const r = await build([create({ accountId: undefined, creditCardId: CARD })]);
    expect(r.items[0]?.lines.join(" ")).toMatch(/Itaú Black/);
  });

  it("update guarda o estado atual e mostra antes → depois", async () => {
    const r = await build([update({ amountCents: 6990 })]);
    expect(r.items[0]?.before).toMatchObject({ amountCents: 5590, description: "Netflix" });
    expect(r.items[0]?.lines.join(" ")).toMatch(/55,90.*69,90/);
  });

  it("recorrência de outro usuário (não encontrada) é descartada", async () => {
    loadRec.mockResolvedValue(null);
    expect((await build([update({ amountCents: 1 })])).items).toEqual([]);
    expect((await build([setActive(false)])).items).toEqual([]);
  });

  it("setActive para o estado em que ela já está é descartado", async () => {
    const r = await build([setActive(true)]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/já está/i);
    expect((await build([setActive(false)])).items[0]?.lines.join(" ")).toMatch(/pausar/i);
  });
});

describe("recurrenceDomain.apply", () => {
  const item = (op: unknown, before: unknown): ProposalItem =>
    ({ id: "item-1", domain: "recurrence", risk: "normal", op, before }) as ProposalItem;

  it("create chama createRecurrenceAction com os campos", async () => {
    const r = await recurrenceDomain.apply(U, item(create(), null), false);
    expect(r).toEqual({ ok: true });
    expect(createAction.mock.calls[0]?.[0]).toMatchObject({
      description: "Netflix",
      amountCents: 5590,
      accountId: ACC,
      frequency: "monthly",
    });
  });

  it("update com before diferente do atual não chama a ação", async () => {
    loadRec.mockResolvedValue(current({ amountCents: 9999 }));
    const r = await recurrenceDomain.apply(
      U,
      item(update({ amountCents: 6990 }), current()),
      false,
    );
    expect(r).toEqual({ ok: false, error: "A recorrência mudou desde a análise" });
    expect(updateAction).not.toHaveBeenCalled();
  });

  it("update chama updateRecurrenceAction com o id e só as mudanças", async () => {
    const r = await recurrenceDomain.apply(
      U,
      item(update({ amountCents: 6990 }), current()),
      false,
    );
    expect(r.ok).toBe(true);
    expect(updateAction).toHaveBeenCalledWith(REC, { amountCents: 6990 });
  });

  it("setActive chama setRecurrenceActiveAction com o id e o booleano", async () => {
    const r = await recurrenceDomain.apply(U, item(setActive(false), current()), false);
    expect(r.ok).toBe(true);
    expect(activeAction).toHaveBeenCalledWith(REC, false);
  });

  it("setActive com estado mudado desde a análise não chama a ação", async () => {
    loadRec.mockResolvedValue(current({ active: false }));
    const r = await recurrenceDomain.apply(U, item(setActive(false), current()), false);
    expect(r.ok).toBe(false);
    expect(activeAction).not.toHaveBeenCalled();
  });

  it("recorrência que sumiu volta como não encontrada", async () => {
    loadRec.mockResolvedValue(null);
    const r = await recurrenceDomain.apply(U, item(setActive(false), current()), false);
    expect(r).toEqual({ ok: false, error: "Recorrência não encontrada" });
  });
});

afterEach(() => vi.useRealTimers());

describe("recurrenceDomain.build: o que o cartão promete", () => {
  it("startDate no passado é descartado (a action geraria tudo desde lá)", async () => {
    const r = await build([create({ startDate: "2025-01-10" })]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/passado|hoje/i);
    expect((await build([create({ startDate: "2026-12-15" })])).items).toHaveLength(1);
  });

  it("endDate antes do startDate, dia do mês em recorrência não mensal e dia da semana em mensal são descartados", async () => {
    expect((await build([create({ endDate: "2026-12-31" })])).items).toEqual([]);
    expect((await build([create({ frequency: "weekly", dayOfMonth: 5 })])).items).toEqual([]);
    expect((await build([create({ dayOfWeek: 2 })])).items).toEqual([]);
  });

  it("o cartão de create mostra data final, limite de ocorrências, dia do mês e intervalo", async () => {
    const r = await build([
      create({ endDate: "2027-12-10", maxOccurrences: 6, interval: 2, dayOfMonth: 5 }),
    ]);
    const line = r.items[0]?.lines.join(" ") ?? "";
    expect(line).toMatch(/até 2027-12-10/);
    expect(line).toMatch(/6 ocorrências/);
    expect(line).toMatch(/dia 5/);
    expect(line).toMatch(/a cada 2 meses/);
  });

  it("update: dia do mês em recorrência não mensal e data final antes do início são descartados", async () => {
    loadRec.mockResolvedValue(current({ frequency: "weekly" }));
    expect((await build([update({ dayOfMonth: 5 })])).items).toEqual([]);
    loadRec.mockResolvedValue(current());
    expect((await build([update({ endDate: "2025-12-31" })])).items).toEqual([]);
    expect((await build([update({ endDate: "2027-12-31" })])).items).toHaveLength(1);
  });

  it("update e pausar avisam que o já gerado não muda; reativar avisa do preenchimento", async () => {
    const upd = await build([update({ amountCents: 6990 })]);
    expect(upd.items[0]?.lines.join(" ")).toMatch(/já gerados.*não mudam/i);
    expect((await build([setActive(false)])).items[0]?.lines.join(" ")).toMatch(/já gerados/i);
    loadRec.mockResolvedValue(current({ active: false }));
    expect((await build([setActive(true)])).items[0]?.lines.join(" ")).toMatch(/período pausado/i);
  });
});
