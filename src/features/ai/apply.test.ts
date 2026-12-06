import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredOperation } from "./schemas";

const U = "11111111-1111-4111-8111-111111111111";
const CAT = "66666666-6666-4666-8666-666666666666";
const CAT2 = "66666666-6666-4666-8666-666666666667";
const CAT3 = "66666666-6666-4666-8666-666666666668";
const INV = "33333333-3333-4333-8333-333333333333";
const T1 = "55555555-5555-4555-8555-555555555551";

const loadProposal = vi.fn();
const markApplied = vi.fn();
const loadCurrent = vi.fn();
const loadInvoiceCard = vi.fn();
const createAction = vi.fn();
const updateAction = vi.fn();
const deleteAction = vi.fn();
const insertRow = vi.fn();

vi.mock("./proposals", () => ({
  loadProposal: (...a: unknown[]) => loadProposal(...a),
  markOperationApplied: (...a: unknown[]) => markApplied(...a),
  isExpired: (p: { expiresAt: Date; status: string }) =>
    p.status !== "pending" || p.expiresAt.getTime() <= Date.now(),
  appliedOperationIds: (p: { applied?: string[] }) => new Set(p.applied ?? []),
}));
vi.mock("./apply-queries", () => ({
  loadCurrentTransaction: (...a: unknown[]) => loadCurrent(...a),
  loadInvoiceCard: (...a: unknown[]) => loadInvoiceCard(...a),
}));
vi.mock("@/features/transactions/actions", () => ({
  createTransactionAction: (...a: unknown[]) => createAction(...a),
  updateTransactionAction: (...a: unknown[]) => updateAction(...a),
  deleteTransactionAction: (...a: unknown[]) => deleteAction(...a),
}));
vi.mock("./installment-row", () => ({
  insertInstallmentRow: (...a: unknown[]) => insertRow(...a),
}));

import { applyOperations } from "./apply";

const base = {
  reason: "r",
  evidence: "e",
  risk: "normal" as const,
  riskLabel: null,
  effectCents: 0,
};

const current = (over: Record<string, unknown> = {}) => ({
  id: T1,
  type: "expense",
  description: "Mercado",
  amountCents: 1000,
  date: "2026-11-05",
  invoiceId: INV,
  installmentNumber: null as number | null,
  installmentTotal: null as number | null,
  childCount: 0,
  categories: [{ categoryId: CAT as string | null, amountCents: 1000 }],
  ...over,
});

const beforeOf = (c: ReturnType<typeof current>) => ({
  description: c.description,
  amountCents: c.amountCents,
  date: c.date,
  invoiceId: c.invoiceId,
  installmentNumber: c.installmentNumber,
  installmentTotal: c.installmentTotal,
  categories: c.categories,
});

function proposal(operations: StoredOperation[], applied: string[] = [], expired = false) {
  loadProposal.mockResolvedValue({
    id: "p1",
    status: "pending",
    expiresAt: new Date(Date.now() + (expired ? -1000 : 3_600_000)),
    payload: {
      cardId: "c",
      invoiceId: INV,
      statementTotalCents: 0,
      appTotalCents: 0,
      operations,
      notes: [],
      applied,
    },
  });
}

const del = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    ...base,
    id,
    type: "delete",
    transactionId: T1,
    before: beforeOf(current()),
    ...extra,
  }) as unknown as StoredOperation;

const createOp = (fields: Record<string, unknown>) =>
  ({
    ...base,
    id: "o1",
    type: "create",
    fields: {
      description: "Uber",
      amountCents: 3994,
      kind: "expense",
      date: "2026-11-05",
      invoiceId: INV,
      categoryId: null,
      ...fields,
    },
    before: null,
  }) as unknown as StoredOperation;

describe("applyOperations", () => {
  beforeEach(() => {
    for (const m of [
      loadProposal,
      markApplied,
      loadCurrent,
      loadInvoiceCard,
      createAction,
      updateAction,
      deleteAction,
      insertRow,
    ])
      m.mockReset();
    loadCurrent.mockResolvedValue(current());
    loadInvoiceCard.mockResolvedValue({ creditCardId: "card1" });
    createAction.mockResolvedValue({ ok: true, data: { id: "new" } });
    updateAction.mockResolvedValue({ ok: true, data: undefined });
    deleteAction.mockResolvedValue({ ok: true, data: undefined });
  });

  it("proposta expirada: nenhum efeito", async () => {
    proposal([del("o1")], [], true);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.error).toBeTruthy();
    expect(deleteAction).not.toHaveBeenCalled();
  });

  it("proposta de outro usuário: erro e nenhuma ação", async () => {
    loadProposal.mockResolvedValue(null);
    const r = await applyOperations("outro", "p1", [{ operationId: "o1", confirmRisk: true }]);
    expect(r.error).toBeTruthy();
    expect(deleteAction).not.toHaveBeenCalled();
  });

  it("alert sem confirmRisk falha só essa linha; as demais seguem", async () => {
    proposal([del("o1", { risk: "alert", riskLabel: "Fatura paga" }), del("o2")]);
    const r = await applyOperations(U, "p1", [
      { operationId: "o1", confirmRisk: false },
      { operationId: "o2", confirmRisk: false },
    ]);
    expect(r.results.find((x) => x.operationId === "o1")?.ok).toBe(false);
    expect(r.results.find((x) => x.operationId === "o2")?.ok).toBe(true);
    expect(deleteAction).toHaveBeenCalledTimes(1);
  });

  it("alert com confirmRisk é aplicado", async () => {
    proposal([del("o1", { risk: "alert", riskLabel: "Fatura paga" })]);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: true }]);
    expect(r.results[0]?.ok).toBe(true);
  });

  it("before diferente do estado atual falha só essa linha", async () => {
    proposal([del("o1")]);
    loadCurrent.mockResolvedValue(current({ amountCents: 1234 }));
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(false);
    expect(r.results[0]?.error).toContain("mudou");
    expect(deleteAction).not.toHaveBeenCalled();
  });

  it("recusa apagar parcela 1 com filhas", async () => {
    const c = current({ installmentNumber: 1, installmentTotal: 3, childCount: 2 });
    loadCurrent.mockResolvedValue(c);
    proposal([del("o1", { before: beforeOf(c) })]);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(false);
    expect(deleteAction).not.toHaveBeenCalled();
  });

  it("alterar valor com 3 divisões envia categories reescaladas somando o novo valor", async () => {
    const c = current({
      amountCents: 6000,
      categories: [
        { categoryId: CAT, amountCents: 1000 },
        { categoryId: CAT2, amountCents: 2000 },
        { categoryId: CAT3, amountCents: 3000 },
      ],
    });
    loadCurrent.mockResolvedValue(c);
    proposal([
      {
        ...base,
        id: "o1",
        type: "update",
        transactionId: T1,
        changes: { amountCents: 6001 },
        before: beforeOf(c),
      } as unknown as StoredOperation,
    ]);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(true);
    const input = updateAction.mock.calls[0]?.[1] as {
      amountCents: number;
      categories: { amountCents: number }[];
    };
    expect(input.amountCents).toBe(6001);
    expect(input.categories.reduce((a, x) => a + x.amountCents, 0)).toBe(6001);
  });

  it("criar sem categoria nem override falha", async () => {
    proposal([createOp({})]);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(false);
    expect(createAction).not.toHaveBeenCalled();
  });

  it("criar com override de categoria usa createTransactionAction", async () => {
    proposal([createOp({})]);
    const r = await applyOperations(U, "p1", [
      { operationId: "o1", confirmRisk: false, overrides: { categoryId: CAT } },
    ]);
    expect(r.results[0]?.ok).toBe(true);
    expect(createAction.mock.calls[0]?.[0]).toMatchObject({
      type: "expense",
      creditCardId: "card1",
      invoiceId: INV,
      amountCents: 3994,
      categories: [{ categoryId: CAT, amountCents: 3994 }],
    });
  });

  it("criar parcela usa insertInstallmentRow com o valor exato", async () => {
    insertRow.mockResolvedValue("row");
    proposal([
      createOp({
        description: "Loja (3/5)",
        amountCents: 6747,
        categoryId: CAT,
        installmentNumber: 3,
        installmentTotal: 5,
      }),
    ]);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(true);
    expect(createAction).not.toHaveBeenCalled();
    expect(insertRow.mock.calls[0]?.[1]).toMatchObject({
      amountCents: 6747,
      installmentNumber: 3,
      installmentTotal: 5,
      description: "Loja (3/5)",
    });
  });

  it("aplicar a mesma seleção de novo não chama nenhuma ação", async () => {
    proposal([del("o1")], ["o1"]);
    const r = await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r.results[0]?.ok).toBe(false);
    expect(deleteAction).not.toHaveBeenCalled();
    expect(markApplied).not.toHaveBeenCalled();
  });

  it("marca como aplicada cada operação bem-sucedida", async () => {
    proposal([del("o1")]);
    await applyOperations(U, "p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(markApplied).toHaveBeenCalledWith(U, "p1", "o1");
  });
});
