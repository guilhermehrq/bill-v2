import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Operation } from "./schemas";

const U = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const INV = "33333333-3333-4333-8333-333333333333";
const INV_PAID = "44444444-4444-4444-8444-444444444444";
const INV_OTHER_CARD = "66666666-6666-4666-8666-666666666666";
const TX1 = "55555555-5555-4555-8555-555555555551";
const TX_OTHER = "55555555-5555-4555-8555-555555555599";

const search = vi.fn();
const listInvoices = vi.fn();
const getInvoice = vi.fn();

vi.mock("@/features/transactions/list-queries", () => ({
  searchTransactions: (...a: unknown[]) => search(...a),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  listInvoicesForCard: (...a: unknown[]) => listInvoices(...a),
  getInvoiceByMonth: (...a: unknown[]) => getInvoice(...a),
}));

import { buildStoredOperations } from "./build-operations";

const appTx = {
  id: TX1,
  description: "Mercado",
  amountCents: 1000,
  type: "expense",
  date: "2026-11-05",
  installmentNumber: null,
  installmentTotal: null,
  categories: [],
};

function setup(status: "current" | "paid" = "current") {
  listInvoices.mockResolvedValue([
    { id: INV, referenceMonth: "2026-12-01", totalCents: 1000, paidCents: 0, status },
    { id: INV_PAID, referenceMonth: "2026-11-01", totalCents: 500, paidCents: 500, status: "paid" },
  ]);
  getInvoice.mockResolvedValue({
    id: INV,
    cardId: CARD,
    referenceMonth: "2026-12-01",
    dueDate: "2026-12-09",
    cardClosingDay: 2,
    status,
    totalCents: 1000,
    paidCents: 0,
  });
  search.mockResolvedValue({ items: [appTx], hasMore: false, total: 1 });
}

const evidence = { reason: "motivo", evidence: "linha" };
const del = (transactionId: string): Operation => ({
  id: "d1",
  type: "delete",
  transactionId,
  ...evidence,
});
const upd = (changes: Extract<Operation, { type: "update" }>["changes"]): Operation => ({
  id: "u1",
  type: "update",
  transactionId: TX1,
  changes,
  ...evidence,
});

const run = (operations: Operation[]) =>
  buildStoredOperations({ userId: U, cardId: CARD, invoiceId: INV, operations });

describe("buildStoredOperations", () => {
  beforeEach(() => {
    for (const m of [search, listInvoices, getInvoice]) m.mockReset();
    setup();
  });

  it("descarta transactionId que não é da fatura e anota o id da operação", async () => {
    const r = await run([del(TX_OTHER)]);
    expect(r).toMatchObject({ ok: true, operations: [] });
    if (r.ok) expect(r.notes.join(" ")).toContain("d1");
  });

  it("descarta fatura de destino fora do cartão", async () => {
    const r = await run([upd({ invoiceId: INV_OTHER_CARD })]);
    expect(r).toMatchObject({ ok: true, operations: [] });
    if (r.ok) expect(r.notes.join(" ")).toContain("u1");
  });

  it("operação sobre fatura paga sai com risk alert e rótulo", async () => {
    setup("paid");
    const r = await run([del(TX1)]);
    expect(r.ok && r.operations[0]).toMatchObject({ risk: "alert", riskLabel: "Fatura paga" });
  });

  it("update de valor devolve effectCents da diferença e before assinado", async () => {
    const r = await run([upd({ amountCents: 1500 })]);
    expect(r.ok && r.operations[0]).toMatchObject({
      effectCents: 500,
      before: { amountCents: 1000, description: "Mercado" },
      risk: "normal",
    });
  });

  it("invoice_not_found quando a fatura não é do cartão", async () => {
    listInvoices.mockResolvedValue([]);
    expect(await run([del(TX1)])).toMatchObject({ ok: false, code: "invoice_not_found" });
  });
});
