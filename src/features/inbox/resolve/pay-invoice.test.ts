// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolvePairOnly, resolvePayInvoice } from "./pay-invoice";
import { ACC, CARD, U, entry, makeFake } from "./test-helpers";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const invoice = (over = {}) => ({
  id: "inv-a",
  referenceMonth: "2026-12-01",
  totalCents: 20000,
  paidCents: 0,
  closingDay: 25,
  ...over,
});
const payment = (over = {}) => entry({ id: "e1", pairEntryId: "e2", ...over });
const credit = (over = {}) =>
  entry({
    id: "e2",
    externalId: "ext-2",
    accountId: null,
    creditCardId: CARD,
    direction: "in",
    pairEntryId: "e1",
    ...over,
  });
const p = { invoiceId: "inv-a", confirmedRisk: false };

describe("resolvePayInvoice", () => {
  it("pagamento parcial: usa o núcleo e marca as duas entradas", async () => {
    const f = makeFake({ entries: [payment(), credit()], invoices: [invoice()] });
    const r = await resolvePayInvoice(U, "e1", p, f.deps);
    expect(r.ok).toBe(true);
    expect(f.deps.payInvoice).toHaveBeenCalledWith(
      U,
      { invoiceId: "inv-a", accountId: ACC, amountCents: 5000, date: "2026-12-10" },
      { sourceExternalId: "ext-1", importId: "imp-1" },
    );
    expect(f.entries.get("e1")).toMatchObject({
      status: "created",
      resolvedTransactionId: "pay-1",
    });
    expect(f.entries.get("e2")).toMatchObject({
      status: "ignored",
      resolution: expect.objectContaining({ pair: "e1" }),
    });
  });

  it("valor informado menor que o da entrada é aceito (parcial)", async () => {
    const f = makeFake({ entries: [payment(), credit()], invoices: [invoice()] });
    await resolvePayInvoice(U, "e1", { ...p, amountCents: 3000 }, f.deps);
    expect(f.deps.payInvoice.mock.calls[0]![1].amountCents).toBe(3000);
  });

  it("valor maior que o saldo em aberto: erro e nada muda", async () => {
    const f = makeFake({
      entries: [payment(), credit()],
      invoices: [invoice({ totalCents: 20000, paidCents: 18000 })],
    });
    const r = await resolvePayInvoice(U, "e1", p, f.deps);
    expect(r.ok === false && r.error).toMatch(/saldo/);
    expect(f.deps.payInvoice).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("pending");
    expect(f.entries.get("e2")!.status).toBe("pending");
  });

  it("existe pagamento lançado à mão: erro orientando a vincular", async () => {
    const f = makeFake({
      entries: [payment(), credit()],
      invoices: [invoice()],
      manualPaymentId: "t-manual",
    });
    const r = await resolvePayInvoice(U, "e1", p, f.deps);
    expect(r.ok === false && r.error).toMatch(/já existe pagamento lançado à mão/i);
    expect(f.deps.payInvoice).not.toHaveBeenCalled();
  });

  it("fatura de outro usuário: erro", async () => {
    const f = makeFake({ entries: [payment(), credit()], invoices: [] });
    expect((await resolvePayInvoice(U, "e1", p, f.deps)).ok).toBe(false);
    expect(f.deps.payInvoice).not.toHaveBeenCalled();
  });

  it("entrada de cartão não paga fatura", async () => {
    const f = makeFake({
      entries: [payment({ accountId: null, creditCardId: CARD })],
      invoices: [invoice()],
    });
    expect((await resolvePayInvoice(U, "e1", p, f.deps)).ok).toBe(false);
  });

  it("claim perdido não cria nada", async () => {
    const f = makeFake({
      entries: [payment({ status: "created" }), credit()],
      invoices: [invoice()],
    });
    expect((await resolvePayInvoice(U, "e1", p, f.deps)).ok).toBe(false);
    expect(f.deps.payInvoice).not.toHaveBeenCalled();
  });

  it("falha do núcleo devolve as duas a pending", async () => {
    const f = makeFake({ entries: [payment(), credit()], invoices: [invoice()] });
    f.deps.payInvoice.mockResolvedValueOnce({ ok: false, error: "boom" });
    expect((await resolvePayInvoice(U, "e1", p, f.deps)).ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("pending");
    expect(f.entries.get("e2")!.status).toBe("pending");
  });

  it("dois cliques simultâneos registram um só pagamento", async () => {
    const f = makeFake({ entries: [payment(), credit()], invoices: [invoice()] });
    const [a, b] = await Promise.all([
      resolvePayInvoice(U, "e1", p, f.deps),
      resolvePayInvoice(U, "e1", p, f.deps),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(f.deps.payInvoice).toHaveBeenCalledTimes(1);
  });
});

describe("resolvePairOnly", () => {
  it("marca o crédito do cartão como ignored com resolution.pair", async () => {
    const f = makeFake({ entries: [payment({ status: "created" }), credit()] });
    expect((await resolvePairOnly(U, "e2", f.deps)).ok).toBe(true);
    expect(f.entries.get("e2")).toMatchObject({
      status: "ignored",
      resolution: expect.objectContaining({ pair: "e1" }),
    });
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
  });

  it("só vale para crédito de cartão", async () => {
    const f = makeFake({ entries: [payment()] });
    expect((await resolvePairOnly(U, "e1", f.deps)).ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("pending");
  });
});
