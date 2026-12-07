import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Operation, StatementExtraction, StatementLine } from "./schemas";

const U = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";
const INV = "33333333-3333-4333-8333-333333333333";
const INV_PAID = "44444444-4444-4444-8444-444444444444";
const TX1 = "55555555-5555-4555-8555-555555555551";
const TX_OTHER = "55555555-5555-4555-8555-555555555599";

const extract = vi.fn();
const propose = vi.fn();
const save = vi.fn();
const search = vi.fn();
const listInvoices = vi.fn();
const getInvoice = vi.fn();

vi.mock("./gemini", () => ({
  extractStatementFromPdf: (...a: unknown[]) => extract(...a),
  proposeOperations: (...a: unknown[]) => propose(...a),
}));
vi.mock("./proposals", () => ({ saveProposal: (...a: unknown[]) => save(...a) }));
vi.mock("@/features/transactions/list-queries", () => ({
  searchTransactions: (...a: unknown[]) => search(...a),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  listInvoicesForCard: (...a: unknown[]) => listInvoices(...a),
  getInvoiceByMonth: (...a: unknown[]) => getInvoice(...a),
}));

import { analyzeInvoicePdf } from "./analyze-invoice";

const line = (amountCents: number): StatementLine => ({
  date: "2026-11-05",
  description: "X",
  amountCents,
  installmentNumber: null,
  installmentTotal: null,
  cardLast4: null,
  kind: "purchase",
});
const statement = (
  total: number,
  lines: StatementLine[],
  dueDate = "2026-12-09",
): StatementExtraction => ({
  statementTotalCents: total,
  dueDate,
  lines,
});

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
  save.mockResolvedValue({ id: "prop1", expiresAt: new Date() });
}

const run = () =>
  analyzeInvoicePdf({ userId: U, cardId: CARD, invoiceId: INV, pdf: new Uint8Array([1]) });

describe("analyzeInvoicePdf", () => {
  beforeEach(() => {
    for (const m of [extract, propose, save, search, listInvoices, getInvoice]) m.mockReset();
    setup();
  });

  it("no_lines quando o PDF não tem linhas", async () => {
    extract.mockResolvedValue(statement(0, []));
    const r = await run();
    expect(r).toMatchObject({ ok: false, code: "no_lines" });
  });

  it("mismatch_total não salva proposta", async () => {
    extract.mockResolvedValue(statement(9999, [line(1000)]));
    const r = await run();
    expect(r).toMatchObject({ ok: false, code: "mismatch_total" });
    expect(save).not.toHaveBeenCalled();
    expect(propose).not.toHaveBeenCalled();
  });

  it("wrong_invoice quando o vencimento difere", async () => {
    extract.mockResolvedValue(statement(1000, [line(1000)], "2027-01-09"));
    expect(await run()).toMatchObject({ ok: false, code: "wrong_invoice" });
  });

  it("wrong_invoice quando quase nada do PDF casa com a fatura (outro cartão, mesmo vencimento)", async () => {
    extract.mockResolvedValue(statement(5000, [line(2000), line(3000)]));
    const r = await run();
    expect(r).toMatchObject({ ok: false, code: "wrong_invoice" });
    expect(propose).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("fatura vazia no app não é recusada por falta de casamento", async () => {
    search.mockResolvedValue({ items: [], hasMore: false, total: 0 });
    extract.mockResolvedValue(statement(5000, [line(2000), line(3000)]));
    propose.mockResolvedValue({ operations: [], notes: [] });
    expect((await run()).ok).toBe(true);
  });

  it("invoice_not_found quando a fatura não é do cartão", async () => {
    listInvoices.mockResolvedValue([]);
    expect(await run()).toMatchObject({ ok: false, code: "invoice_not_found" });
  });

  it("descarta operação com transactionId de fora e registra em notes", async () => {
    extract.mockResolvedValue(statement(1000, [line(1000)]));
    const ops: Operation[] = [
      { id: "o1", type: "delete", transactionId: TX_OTHER, reason: "r", evidence: "e" },
    ];
    propose.mockResolvedValue({ operations: ops, notes: [] });
    const r = await run();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.operations).toHaveLength(0);
    expect(r.summary.notes.join(" ")).toContain("o1");
  });

  it("operação em fatura paga sai com risk alert", async () => {
    setup("paid");
    extract.mockResolvedValue(statement(1000, [line(1000)]));
    const ops: Operation[] = [
      {
        id: "o2",
        type: "update",
        transactionId: TX1,
        changes: { amountCents: 1500 },
        reason: "r",
        evidence: "e",
      },
    ];
    propose.mockResolvedValue({ operations: ops, notes: [] });
    const r = await run();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const op = r.summary.operations[0];
    expect(op?.risk).toBe("alert");
    expect(op?.riskLabel).toBe("Fatura paga");
    expect(op?.effectCents).toBe(500);
    expect(op?.before).toMatchObject({ amountCents: 1000 });
  });

  it("caminho feliz salva a proposta com os totais", async () => {
    extract.mockResolvedValue(statement(1000, [line(1000)]));
    propose.mockResolvedValue({ operations: [], notes: ["ok"] });
    const r = await run();
    expect(r).toMatchObject({ ok: true, proposalId: "prop1" });
    expect(save.mock.calls[0]?.[0]).toBe(U);
    expect(save.mock.calls[0]?.[2]).toMatchObject({
      cardId: CARD,
      invoiceId: INV,
      statementTotalCents: 1000,
      appTotalCents: 1000,
    });
  });
});
