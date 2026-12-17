import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatProposalPayload } from "./domains/types";

const U = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const INV = "33333333-3333-4333-8333-333333333333";
const TX_OK = "55555555-5555-4555-8555-555555555551";
const ACC = "22222222-2222-4222-8222-2222222222aa";
const CAT = "66666666-6666-4666-8666-666666666666";
const TX_OTHER_CARD = "55555555-5555-4555-8555-555555555599";

const search = vi.fn();
const createAction = vi.fn();
const updateAction = vi.fn();
const deleteAction = vi.fn();

// Proposta em memória: salvar, carregar, reservar, recusar.
const store = {
  payload: null as ChatProposalPayload | null,
  status: "pending",
  applied: new Set<string>(),
};

vi.mock("@/features/transactions/list-queries", () => ({
  searchTransactions: (...a: unknown[]) => search(...a),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  listInvoicesForCard: async () => [
    { id: INV, referenceMonth: "2026-12-01", totalCents: 1000, paidCents: 0, status: "current" },
  ],
  getInvoiceByMonth: async () => ({
    id: INV,
    cardId: CARD,
    referenceMonth: "2026-12-01",
    dueDate: "2026-12-09",
    cardClosingDay: 2,
    status: "current",
    totalCents: 1000,
    paidCents: 0,
  }),
}));
vi.mock("@/features/transactions/actions", () => ({
  createTransactionAction: (...a: unknown[]) => createAction(...a),
  updateTransactionAction: (...a: unknown[]) => updateAction(...a),
  deleteTransactionAction: (...a: unknown[]) => deleteAction(...a),
}));
vi.mock("./apply-queries", () => ({
  loadCurrentTransaction: async (_u: string, id: string) =>
    id === TX_OK
      ? {
          id,
          type: "expense",
          description: "Mercado",
          amountCents: 1000,
          date: "2026-11-05",
          invoiceId: INV,
          installmentNumber: null,
          installmentTotal: null,
          childCount: 0,
          categories: [],
        }
      : null,
  loadInvoiceCard: async () => ({ creditCardId: CARD }),
  loadInvoiceStatus: async () => "current",
}));
vi.mock("./account-queries", () => ({
  loadAccountTransaction: vi.fn(),
  ownedAccounts: async () => new Map([[ACC, "Nubank"]]),
}));
const loadBudgetAmount = vi.fn();
const loadRecurrence = vi.fn();
const upsertBudget = vi.fn();
const setActive = vi.fn();
vi.mock("./planning-queries", () => ({
  loadBudgetAmount: (...a: unknown[]) => loadBudgetAmount(...a),
  countBudgets: vi.fn(),
  loadGoal: vi.fn(),
  loadRecurrence: (...a: unknown[]) => loadRecurrence(...a),
  ownedCards: vi.fn(),
}));
vi.mock("@/features/recurrences/actions", () => ({
  createRecurrenceAction: vi.fn(),
  updateRecurrenceAction: vi.fn(),
  setRecurrenceActiveAction: (...a: unknown[]) => setActive(...a),
}));
vi.mock("@/features/goals/queries", () => ({ listGoals: vi.fn() }));
vi.mock("@/features/recurrences/queries", () => ({ listRecurrences: vi.fn() }));
vi.mock("@/features/budgets/actions", () => ({
  upsertBudgetAction: (...a: unknown[]) => upsertBudget(...a),
  copyBudgetsFromMonthAction: vi.fn(),
}));
vi.mock("@/features/goals/actions", () => ({ contributeGoalAction: vi.fn() }));
vi.mock("./installment-row", () => ({ insertInstallmentRow: vi.fn() }));
vi.mock("./proposals", () => ({
  saveProposal: async (_u: string, _k: string, payload: ChatProposalPayload) => {
    store.payload = payload;
    return { id: "p1", expiresAt: new Date() };
  },
  loadProposal: async () =>
    store.payload
      ? {
          id: "p1",
          status: store.status,
          expiresAt: new Date(Date.now() + 3_600_000),
          payload: { ...store.payload, applied: [...store.applied] },
        }
      : null,
  isExpired: (p: { status: string }) => p.status !== "pending",
  appliedOperationIds: (p: { applied?: string[] }) => new Set(p.applied ?? []),
  reserveOperation: async (_u: string, _p: string, op: string) => {
    if (store.applied.has(op)) return false;
    store.applied.add(op);
    return true;
  },
  releaseOperation: async (_u: string, _p: string, op: string) => void store.applied.delete(op),
  rejectProposal: async () => {
    if (store.status !== "pending") return false;
    store.status = "rejected";
    return true;
  },
}));
// As ferramentas de leitura extras tocam o banco; aqui só importa `buscarTransacoes`.
vi.mock("@/features/cards/queries", () => ({ listFormCardOptions: vi.fn() }));
vi.mock("@/features/transactions/queries", () => ({
  listFormAccountOptions: vi.fn(),
  listFormCategoryOptions: async () => [
    { id: CAT, name: "Mercado", parentName: null, type: "expense" },
  ],
}));
vi.mock("@/features/budgets/queries", () => ({ loadBudgetsOverview: vi.fn() }));
vi.mock("@/features/settings/queries", () => ({ getUserSettings: vi.fn() }));

import { applyChatProposal } from "./apply-chat";
import { buildChatTools } from "./chat-tools";
import { rejectProposal } from "./proposals";

type Exec = (input: unknown, opts?: unknown) => Promise<unknown>;
const run = (name: string, input: unknown) =>
  (buildChatTools(U)[name] as unknown as { execute: Exec }).execute(input, {});

const row = {
  id: TX_OK,
  description: "Mercado",
  amountCents: 1000,
  type: "expense" as const,
  date: "2026-11-05",
  installmentNumber: null,
  installmentTotal: null,
  categories: [],
};

const evidence = { reason: "duplicado", evidence: "linha 3" };
const proposeInput = {
  cardId: CARD,
  invoiceId: INV,
  operations: [
    { id: "ok", type: "delete", transactionId: TX_OK, ...evidence },
    { id: "alheio", type: "delete", transactionId: TX_OTHER_CARD, ...evidence },
  ],
};

describe("aceite do chat", () => {
  beforeEach(() => {
    for (const m of [search, createAction, updateAction, deleteAction]) m.mockReset();
    store.payload = null;
    store.status = "pending";
    store.applied = new Set();
    search.mockResolvedValue({ items: [row], hasMore: false, total: 1 });
    deleteAction.mockResolvedValue({ ok: true });
  });

  it("pergunta → ferramenta de leitura consulta só o userId da sessão", async () => {
    await run("buscarTransacoes", { invoiceId: INV, userId: "invasor" });
    expect(search).toHaveBeenCalled();
    expect(search.mock.calls.every((c) => c[0] === U)).toBe(true);
  });

  it("pedido de ajuste salva só a operação válida, anota o descarte e não escreve nada", async () => {
    const out = (await run("propor_fatura", proposeInput)) as {
      ok: boolean;
      proposal: ChatProposalPayload;
    };
    expect(out.ok).toBe(true);
    expect(out.proposal.items.map((i) => i.id)).toEqual(["item-1"]);
    expect(out.proposal.notes.join(" ")).toContain("alheio");
    expect(store.payload?.items).toHaveLength(1);
    for (const m of [createAction, updateAction, deleteAction]) expect(m).not.toHaveBeenCalled();
  });

  it("aprovar aplica só o item escolhido, uma única vez", async () => {
    await run("propor_fatura", proposeInput);
    const sel = [{ itemId: "item-1", confirmRisk: false }];
    const first = await applyChatProposal(U, "p1", sel);
    const second = await applyChatProposal(U, "p1", sel);
    expect(first.results).toEqual([{ itemId: "item-1", ok: true }]);
    expect(second.results[0]).toMatchObject({ ok: false, error: "Já aplicada anteriormente" });
    expect(deleteAction).toHaveBeenCalledTimes(1);
    expect(deleteAction).toHaveBeenCalledWith(TX_OK);
  });

  it("recusar impede aplicar depois", async () => {
    await run("propor_fatura", proposeInput);
    expect(await rejectProposal(U, "p1")).toBe(true);
    const r = await applyChatProposal(U, "p1", [{ itemId: "item-1", confirmRisk: false }]);
    expect(r).toEqual({ results: [], error: "Proposta expirada ou recusada" });
    expect(deleteAction).not.toHaveBeenCalled();
  });

  const expense = (date: string) => ({
    operations: [
      {
        id: "x",
        type: "create",
        fields: {
          kind: "expense",
          accountId: ACC,
          description: "Mercado",
          amountCents: 5000,
          date,
          categoryId: CAT,
          isPaid: true,
        },
        reason: "pedido do usuário",
        evidence: "mensagem",
      },
    ],
  });

  it("despesa em conta do mês corrente: propõe sem escrever e aprovar cria uma vez", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(
      new Date(),
    );
    createAction.mockResolvedValue({ ok: true, data: { id: "n" } });
    const out = (await run("propor_conta", expense(today))) as {
      ok: boolean;
      proposal: ChatProposalPayload;
    };
    expect(out.ok).toBe(true);
    expect(out.proposal.items[0]).toMatchObject({ domain: "account", risk: "normal" });
    expect(createAction).not.toHaveBeenCalled();
    const sel = [{ itemId: "item-1", confirmRisk: false }];
    await applyChatProposal(U, "p1", sel);
    await applyChatProposal(U, "p1", sel);
    expect(createAction).toHaveBeenCalledTimes(1);
  });

  it("despesa de mês passado vem alert e sem confirmRisk nada é criado", async () => {
    createAction.mockResolvedValue({ ok: true, data: { id: "n" } });
    const out = (await run("propor_conta", expense("2020-01-10"))) as {
      proposal: ChatProposalPayload;
    };
    expect(out.proposal.items[0]).toMatchObject({ risk: "alert", riskLabel: "Mês já fechado" });
    const r = await applyChatProposal(U, "p1", [{ itemId: "item-1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(false);
    expect(createAction).not.toHaveBeenCalled();
    const r2 = await applyChatProposal(U, "p1", [{ itemId: "item-1", confirmRisk: true }]);
    expect(r2.results[0]?.ok).toBe(true);
    expect(createAction).toHaveBeenCalledTimes(1);
  });

  it("orçamento de R$ 800 para Mercado em janeiro: propõe sem escrever e aprovar chama upsert uma vez", async () => {
    loadBudgetAmount.mockResolvedValue(null);
    upsertBudget.mockResolvedValue({ ok: true, data: undefined });
    const out = (await run("propor_orcamento", {
      operations: [
        {
          id: "b",
          type: "set",
          categoryId: CAT,
          month: "2027-01-01",
          amountCents: 80000,
          reason: "pedido do usuário",
          evidence: "mensagem",
        },
      ],
    })) as { ok: boolean; proposal: ChatProposalPayload };
    expect(out.ok).toBe(true);
    expect(out.proposal.items[0]).toMatchObject({ domain: "budget", risk: "normal" });
    expect(upsertBudget).not.toHaveBeenCalled();
    const sel = [{ itemId: "item-1", confirmRisk: false }];
    await applyChatProposal(U, "p1", sel);
    await applyChatProposal(U, "p1", sel);
    expect(upsertBudget).toHaveBeenCalledTimes(1);
    expect(upsertBudget).toHaveBeenCalledWith({
      categoryId: CAT,
      month: "2027-01-01",
      amountCents: 80000,
    });
  });

  it("pausar a recorrência X gera setActive e só pausa ao aprovar", async () => {
    const REC = "99999999-9999-4999-8999-999999999991";
    loadRecurrence.mockResolvedValue({
      id: REC,
      description: "Netflix",
      amountCents: 5590,
      endDate: null,
      dayOfMonth: 10,
      active: true,
    });
    setActive.mockResolvedValue({ ok: true, data: undefined });
    const out = (await run("propor_recorrencia", {
      operations: [
        {
          id: "p",
          type: "setActive",
          recurrenceId: REC,
          active: false,
          reason: "r",
          evidence: "e",
        },
      ],
    })) as { ok: boolean };
    expect(out.ok).toBe(true);
    expect(setActive).not.toHaveBeenCalled();
    await applyChatProposal(U, "p1", [{ itemId: "item-1", confirmRisk: false }]);
    expect(setActive).toHaveBeenCalledWith(REC, false);
  });

  it("nenhum propor_* aceita criar categoria", () => {
    const tools = buildChatTools(U) as unknown as Record<
      string,
      { inputSchema: { safeParse: (v: unknown) => { success: boolean } } }
    >;
    for (const name of Object.keys(tools).filter((n) => n.startsWith("propor_"))) {
      const r = tools[name]!.inputSchema.safeParse({
        operations: [{ id: "x", type: "createCategory", name: "Nova", reason: "r", evidence: "e" }],
      });
      expect(r.success).toBe(false);
    }
  });
});
