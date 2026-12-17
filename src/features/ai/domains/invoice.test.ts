import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredOperation } from "../schemas";

const U = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const INV = "33333333-3333-4333-8333-333333333333";
const CAT = "66666666-6666-4666-8666-666666666666";
const OTHER_CAT = "77777777-7777-4777-8777-777777777777";
const TX1 = "55555555-5555-4555-8555-555555555551";

const build = vi.fn();
const applyOne = vi.fn();

vi.mock("../build-operations", () => ({
  buildStoredOperations: (...a: unknown[]) => build(...a),
}));
const catOptions = vi.fn();
const listInvoices = vi.fn();
vi.mock("@/features/transactions/queries", () => ({
  listFormCategoryOptions: (...a: unknown[]) => catOptions(...a),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  listInvoicesForCard: (...a: unknown[]) => listInvoices(...a),
}));
vi.mock("../apply", () => ({ applyOne: (...a: unknown[]) => applyOne(...a) }));

import { invoiceDomain } from "./invoice";

const stored = (over: Partial<StoredOperation> = {}): StoredOperation =>
  ({
    id: "u1",
    type: "update",
    transactionId: TX1,
    changes: { amountCents: 1500 },
    reason: "valor errado",
    evidence: "linha 3",
    risk: "normal",
    riskLabel: null,
    before: { description: "Mercado", amountCents: 1000, date: "2026-11-05" },
    effectCents: 500,
    ...over,
  }) as StoredOperation;

const ctx = { cardId: CARD, invoiceId: INV };
const invoice = { id: INV, referenceMonth: "2026-12-01", totalCents: 1000, status: "current" };

describe("invoiceDomain", () => {
  beforeEach(() => {
    build.mockReset();
    applyOne.mockReset();
    catOptions.mockReset();
    listInvoices.mockReset();
    catOptions.mockResolvedValue([{ id: CAT, name: "Mercado", parentName: null }]);
    listInvoices.mockResolvedValue([{ id: INV, referenceMonth: "2026-12-01" }]);
  });

  it("build: operação válida vira item com domain, risco, linhas e rodapé do total", async () => {
    build.mockResolvedValue({ ok: true, operations: [stored()], notes: [], invoice });
    const r = await invoiceDomain.build(U, ctx, []);
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      id: "u1",
      domain: "invoice",
      action: "update",
      risk: "normal",
      reason: "valor errado",
    });
    expect(r.items[0]?.lines.join(" ")).toMatch(/15,00/);
    expect(r.footer).toMatch(/10,00.*15,00/);
  });

  it("build: o que foi descartado vira nota e não gera item", async () => {
    build.mockResolvedValue({
      ok: true,
      operations: [],
      notes: ["Operação x descartada: outro cartão"],
      invoice,
    });
    const r = await invoiceDomain.build(U, ctx, []);
    expect(r.items).toEqual([]);
    expect(r.notes).toEqual(["Operação x descartada: outro cartão"]);
  });

  it("build: fatura que não é do cartão devolve zero itens e a mensagem como nota", async () => {
    build.mockResolvedValue({
      ok: false,
      code: "invoice_not_found",
      message: "Fatura não encontrada",
    });
    const r = await invoiceDomain.build(U, ctx, []);
    expect(r.items).toEqual([]);
    expect(r.notes).toEqual(["Fatura não encontrada"]);
  });

  it("apply: delega a applyOne com a operação guardada e o confirmRisk", async () => {
    applyOne.mockResolvedValue({ ok: true });
    const op = stored();
    const item = { id: "u1", op, risk: "normal" } as never;
    const r = await invoiceDomain.apply(U, item, true);
    expect(r).toEqual({ ok: true });
    expect(applyOne).toHaveBeenCalledWith(U, op, { operationId: "u1", confirmRisk: true });
  });

  const upd = (id: string, extra: object = {}) => ({
    id,
    type: "update" as const,
    transactionId: TX1,
    changes: { amountCents: 1500, ...extra },
    reason: "r",
    evidence: "e",
  });

  it("build: ids repetidos do modelo viram ids únicos antes de validar", async () => {
    build.mockResolvedValue({ ok: true, operations: [], notes: [], invoice });
    await invoiceDomain.build(U, ctx, [upd("1"), upd("1")] as never);
    const sent = (build.mock.calls[0]?.[0] as { operations: { id: string }[] }).operations;
    expect(new Set(sent.map((o) => o.id)).size).toBe(2);
  });

  it("build: categoria que não é do usuário é descartada com nota e não chega ao build", async () => {
    build.mockResolvedValue({ ok: true, operations: [], notes: [], invoice });
    const r = await invoiceDomain.build(U, ctx, [
      upd("a", { categories: [{ categoryId: OTHER_CAT, amountCents: 1500 }] }),
      upd("b", { categories: [{ categoryId: CAT, amountCents: 1500 }] }),
    ] as never);
    const sent = (build.mock.calls[0]?.[0] as { operations: unknown[] }).operations;
    expect(sent).toHaveLength(1);
    expect(r.notes.join(" ")).toMatch(/categoria/i);
  });

  it("build: criar sem categoria é descartado com nota pedindo a categoria", async () => {
    build.mockResolvedValue({ ok: true, operations: [], notes: [], invoice });
    const create = {
      id: "c",
      type: "create",
      fields: {
        description: "X",
        amountCents: 100,
        kind: "expense",
        date: "2026-12-01",
        invoiceId: INV,
        categoryId: null,
      },
      reason: "r",
      evidence: "e",
    };
    const r = await invoiceDomain.build(U, ctx, [create] as never);
    expect((build.mock.calls[0]?.[0] as { operations: unknown[] }).operations).toHaveLength(0);
    expect(r.notes.join(" ")).toMatch(/categoria/i);
  });

  it("build: a linha mostra o nome da categoria nova e a fatura de destino", async () => {
    const op = stored({
      changes: { categories: [{ categoryId: CAT, amountCents: 1000 }], invoiceId: INV },
    } as never);
    build.mockResolvedValue({ ok: true, operations: [op], notes: [], invoice });
    const r = await invoiceDomain.build(U, ctx, []);
    const line = r.items[0]?.lines.join(" ") ?? "";
    expect(line).toMatch(/Mercado/);
    expect(line).toMatch(/12\/2026|2026-12/);
  });
});
