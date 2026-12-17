import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredOperation } from "../schemas";

const U = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const INV = "33333333-3333-4333-8333-333333333333";
const TX1 = "55555555-5555-4555-8555-555555555551";

const build = vi.fn();
const applyOne = vi.fn();

vi.mock("../build-operations", () => ({
  buildStoredOperations: (...a: unknown[]) => build(...a),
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
});
