import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalItem } from "./types";

const U = "11111111-1111-4111-8111-111111111111";
const ACC = "22222222-2222-4222-8222-222222222222";
const ACC2 = "22222222-2222-4222-8222-222222222223";
const FOREIGN = "22222222-2222-4222-8222-222222222999";
const CAT = "66666666-6666-4666-8666-666666666666";
const INCOME_CAT = "66666666-6666-4666-8666-666666666777";
const TX = "55555555-5555-4555-8555-555555555551";

const loadTx = vi.fn();
const ownedAccounts = vi.fn();
const catOptions = vi.fn();
const createAction = vi.fn();
const updateAction = vi.fn();
const deleteAction = vi.fn();

vi.mock("../account-queries", () => ({
  loadAccountTransaction: (...a: unknown[]) => loadTx(...a),
  ownedAccounts: (...a: unknown[]) => ownedAccounts(...a),
}));
vi.mock("@/features/transactions/queries", () => ({
  listFormCategoryOptions: (...a: unknown[]) => catOptions(...a),
}));
vi.mock("@/features/transactions/actions", () => ({
  createTransactionAction: (...a: unknown[]) => createAction(...a),
  updateTransactionAction: (...a: unknown[]) => updateAction(...a),
  deleteTransactionAction: (...a: unknown[]) => deleteAction(...a),
}));

import { accountDomain, classifyAccountRisk } from "./account";

const ev = { reason: "r", evidence: "e" };
const create = (over: object = {}) => ({
  id: "c",
  type: "create" as const,
  fields: {
    kind: "expense" as const,
    accountId: ACC,
    description: "Mercado",
    amountCents: 5000,
    date: "2026-12-10",
    categoryId: CAT,
    isPaid: true,
    ...over,
  },
  ...ev,
});
const update = (changes: object, id = "u") => ({
  id,
  type: "update" as const,
  transactionId: TX,
  changes,
  ...ev,
});
const del = () => ({ id: "d", type: "delete" as const, transactionId: TX, ...ev });
const transfer = (over: object = {}) => ({
  id: "t",
  type: "transfer" as const,
  fields: {
    sourceAccountId: ACC,
    destinationAccountId: ACC2,
    description: "Reserva",
    amountCents: 10000,
    date: "2026-12-10",
    ...over,
  },
  ...ev,
});

const current = (over: object = {}) => ({
  id: TX,
  type: "expense",
  accountId: ACC,
  creditCardId: null,
  description: "Mercado",
  amountCents: 5000,
  date: "2026-12-05",
  isPaid: true,
  installmentNumber: null,
  installmentOfId: null,
  recurrenceId: null,
  hasReimbursement: false,
  categories: [{ categoryId: CAT, amountCents: 5000 }],
  ...over,
});

const build = (ops: unknown[]) => accountDomain.build(U, {}, ops as never);

describe("classifyAccountRisk", () => {
  it("mês anterior é alert; mês corrente e futuro são normal", () => {
    expect(classifyAccountRisk("2026-11-30", "2026-12-15")).toBe("alert");
    expect(classifyAccountRisk("2026-12-01", "2026-12-15")).toBe("normal");
    expect(classifyAccountRisk("2027-01-05", "2026-12-15")).toBe("normal");
  });
});

describe("accountDomain.build", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
    for (const m of [loadTx, ownedAccounts, catOptions, createAction, updateAction, deleteAction])
      m.mockReset();
    ownedAccounts.mockResolvedValue(
      new Map([
        [ACC, "Nubank"],
        [ACC2, "Reserva"],
      ]),
    );
    catOptions.mockResolvedValue([
      { id: CAT, name: "Mercado", parentName: null, type: "expense" },
      { id: INCOME_CAT, name: "Salário", parentName: null, type: "income" },
    ]);
    loadTx.mockResolvedValue(current());
  });
  afterEach(() => vi.useRealTimers());

  it("create com conta de outro usuário é descartado com nota", async () => {
    const r = await build([create({ accountId: FOREIGN })]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/conta/i);
  });

  it("create válido do mês corrente é normal, com linha legível e id único", async () => {
    const r = await build([create(), create()]);
    expect(r.items).toHaveLength(2);
    expect(new Set(r.items.map((i) => i.id)).size).toBe(2);
    expect(r.items[0]).toMatchObject({ domain: "account", action: "create", risk: "normal" });
    expect(r.items[0]?.lines.join(" ")).toMatch(/Mercado.*50,00.*Nubank/);
  });

  it("data de mês anterior vira alert com o rótulo Mês já fechado", async () => {
    const r = await build([create({ date: "2026-11-20" })]);
    expect(r.items[0]).toMatchObject({ risk: "alert", riskLabel: "Mês já fechado" });
  });

  it("categoria de outro usuário descarta a operação", async () => {
    const r = await build([create({ categoryId: "66666666-6666-4666-8666-666666666999" })]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/categoria/i);
  });

  it("receita com categoria de despesa (e o inverso) é descartada com nota", async () => {
    const a = await build([create({ kind: "income" })]);
    expect(a.items).toEqual([]);
    expect(a.notes.join(" ")).toMatch(/tipo/i);
    const b = await build([create({ categoryId: INCOME_CAT })]);
    expect(b.items).toEqual([]);
  });

  it("update que troca para categoria de outro tipo é descartado", async () => {
    const r = await build([update({ categoryId: INCOME_CAT })]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/tipo/i);
  });

  it("transferência entre contas do usuário gera item; conta alheia é descartada", async () => {
    expect((await build([transfer()])).items[0]).toMatchObject({ action: "create" });
    const r = await build([transfer({ destinationAccountId: FOREIGN })]);
    expect(r.items).toEqual([]);
  });

  it("transferência com origem igual ao destino é descartada", async () => {
    const r = await build([transfer({ destinationAccountId: ACC })]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/diferent|mesma/i);
  });

  it.each([
    ["transferência", { type: "transfer" }],
    ["lançamento de cartão", { creditCardId: "x", accountId: null }],
    ["parcela", { installmentNumber: 1 }],
    ["recorrência", { recurrenceId: "x" }],
  ])("update/delete de %s é descartado", async (_n, over) => {
    loadTx.mockResolvedValue(current(over));
    expect((await build([update({ amountCents: 100 })])).items).toEqual([]);
    expect((await build([del()])).items).toEqual([]);
  });

  it("lançamento inexistente ou de outro usuário é descartado", async () => {
    loadTx.mockResolvedValue(null);
    const r = await build([del()]);
    expect(r.items).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/não encontrado|não pertence/i);
  });

  it("com vínculo de reembolso não deixa apagar nem mudar valor, mas deixa mudar descrição", async () => {
    loadTx.mockResolvedValue(current({ hasReimbursement: true }));
    expect((await build([del()])).items).toEqual([]);
    expect((await build([update({ amountCents: 100 })])).items).toEqual([]);
    expect((await build([update({ description: "Novo" })])).items).toHaveLength(1);
  });

  it("update de lançamento de mês passado é alert mesmo mudando para o mês corrente", async () => {
    loadTx.mockResolvedValue(current({ date: "2026-10-05" }));
    const r = await build([update({ date: "2026-12-05" })]);
    expect(r.items[0]?.risk).toBe("alert");
  });

  it("update guarda o estado anterior para revalidar", async () => {
    const r = await build([update({ amountCents: 6000 })]);
    expect(r.items[0]?.before).toMatchObject({
      description: "Mercado",
      amountCents: 5000,
      date: "2026-12-05",
    });
    expect(r.items[0]?.lines.join(" ")).toMatch(/60,00/);
  });
});

describe("accountDomain.apply", () => {
  const item = (op: unknown, over: Partial<ProposalItem> = {}): ProposalItem =>
    ({
      id: "item-1",
      domain: "account",
      action: "update",
      risk: "normal",
      riskLabel: null,
      op,
      before: {
        description: "Mercado",
        amountCents: 5000,
        date: "2026-12-05",
        isPaid: true,
        categories: [{ categoryId: CAT, amountCents: 5000 }],
      },
      ...over,
    }) as ProposalItem;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
    for (const m of [loadTx, createAction, updateAction, deleteAction]) m.mockReset();
    loadTx.mockResolvedValue(current());
    createAction.mockResolvedValue({ ok: true, data: { id: "n" } });
    updateAction.mockResolvedValue({ ok: true });
    deleteAction.mockResolvedValue({ ok: true });
  });
  afterEach(() => vi.useRealTimers());

  const stored = (op: object) => ({ ...op, before: null });

  it("before diferente do estado atual recusa e não chama a ação", async () => {
    loadTx.mockResolvedValue(current({ amountCents: 7777 }));
    const r = await accountDomain.apply(U, item(stored(update({ description: "N" }))), false);
    expect(r).toEqual({ ok: false, error: "O lançamento mudou desde a análise" });
    expect(updateAction).not.toHaveBeenCalled();
  });

  it("item alert sem confirmRisk não chama a ação de criar", async () => {
    const r = await accountDomain.apply(
      U,
      item(stored(create({ date: "2026-11-20" })), { risk: "alert", action: "create" }),
      false,
    );
    expect(r.ok).toBe(false);
    expect(createAction).not.toHaveBeenCalled();
  });

  it("risco é recalculado na hora: item marcado normal mas de mês fechado exige confirmação", async () => {
    const r = await accountDown();
    expect(r.ok).toBe(false);
    expect(createAction).not.toHaveBeenCalled();
    async function accountDown() {
      return accountDomain.apply(
        U,
        item(stored(create({ date: "2026-10-01" })), { action: "create" }),
        false,
      );
    }
  });

  it("create chama createTransactionAction com conta e categoria", async () => {
    const r = await accountDomain.apply(U, item(stored(create()), { action: "create" }), false);
    expect(r).toEqual({ ok: true });
    expect(createAction).toHaveBeenCalledTimes(1);
    expect(createAction.mock.calls[0]?.[0]).toMatchObject({
      type: "expense",
      accountId: ACC,
      categories: [{ categoryId: CAT, amountCents: 5000 }],
      amountCents: 5000,
      isPaid: true,
    });
  });

  it("transfer chama createTransactionAction com type transfer", async () => {
    await accountDomain.apply(U, item(stored(transfer()), { action: "create" }), false);
    expect(createAction.mock.calls[0]?.[0]).toMatchObject({
      type: "transfer",
      sourceAccountId: ACC,
      destinationAccountId: ACC2,
      amountCents: 10000,
    });
  });

  it("update de valor com várias divisões reescala e a soma fecha", async () => {
    loadTx.mockResolvedValue(
      current({
        categories: [
          { categoryId: CAT, amountCents: 3000 },
          { categoryId: "66666666-6666-4666-8666-666666666998", amountCents: 2000 },
        ],
      }),
    );
    const it2 = item(stored(update({ amountCents: 10000 })), {
      before: {
        description: "Mercado",
        amountCents: 5000,
        date: "2026-12-05",
        isPaid: true,
        categories: [
          { categoryId: CAT, amountCents: 3000 },
          { categoryId: "66666666-6666-4666-8666-666666666998", amountCents: 2000 },
        ],
      },
    });
    const r = await accountDomain.apply(U, it2, false);
    expect(r.ok).toBe(true);
    const arg = updateAction.mock.calls[0]?.[1] as {
      categories: { amountCents: number }[];
      scope: string;
    };
    expect(arg.scope).toBe("only");
    expect(arg.categories.reduce((s, c) => s + c.amountCents, 0)).toBe(10000);
  });

  it("delete chama deleteTransactionAction só com o id", async () => {
    const r = await accountDomain.apply(U, item(stored(del()), { action: "delete" }), false);
    expect(r).toEqual({ ok: true });
    expect(deleteAction).toHaveBeenCalledWith(TX);
  });

  it("erro da ação volta como falha do item", async () => {
    updateAction.mockResolvedValue({ ok: false, error: "Dados inválidos" });
    const r = await accountDomain.apply(U, item(stored(update({ description: "N" }))), false);
    expect(r).toEqual({ ok: false, error: "Dados inválidos" });
  });

  it("vínculo de reembolso criado depois da proposta bloqueia apagar na hora de aplicar", async () => {
    loadTx.mockResolvedValue(current({ hasReimbursement: true }));
    const r = await accountDomain.apply(U, item(stored(del()), { action: "delete" }), false);
    expect(r.ok).toBe(false);
    expect(deleteAction).not.toHaveBeenCalled();
  });

  it("vínculo de reembolso novo também bloqueia mudar valor, mas não descrição", async () => {
    loadTx.mockResolvedValue(current({ hasReimbursement: true }));
    const amount = await accountDomain.apply(U, item(stored(update({ amountCents: 9000 }))), false);
    expect(amount.ok).toBe(false);
    expect(updateAction).not.toHaveBeenCalled();
    const desc = await accountDomain.apply(U, item(stored(update({ description: "N" }))), false);
    expect(desc.ok).toBe(true);
  });
});
