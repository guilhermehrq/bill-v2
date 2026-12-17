import { beforeEach, describe, expect, it, vi } from "vitest";
import { APP_ONLY, PDF_AMOUNTS, PDF_ONLY, buildAppAmounts } from "./fixtures/dez-2026";
import type { ProposeInput } from "./gemini";
import type { Operation } from "./schemas";

const CARD = "22222222-2222-4222-8222-222222222222";
const INV = "33333333-3333-4333-8333-333333333333";
const OTHER_CARD_TX = "55555555-5555-4555-8555-555555555599";

const extract = vi.fn();
const propose = vi.fn();
const save = vi.fn();

vi.mock("./gemini", () => ({
  extractStatementFromPdf: (...a: unknown[]) => extract(...a),
  proposeOperations: (...a: unknown[]) => propose(...a),
}));
vi.mock("./proposals", () => ({ saveProposal: (...a: unknown[]) => save(...a) }));

const appAmounts = buildAppAmounts();
const appTotal = appAmounts.reduce((a, b) => a + b, 0);

vi.mock("@/features/transactions/list-queries", () => ({
  searchTransactions: async () => ({
    items: appAmounts.map((a, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      description: `Lançamento ${i}`,
      amountCents: Math.abs(a),
      type: a < 0 ? "income" : "expense",
      date: "2026-11-05",
      installmentNumber: null,
      installmentTotal: null,
      categories: [],
    })),
    hasMore: false,
    total: appAmounts.length,
  }),
}));
vi.mock("@/features/cards/invoice-queries", () => ({
  listInvoicesForCard: async () => [
    {
      id: INV,
      referenceMonth: "2026-12-01",
      totalCents: appTotal,
      paidCents: 0,
      status: "current",
    },
  ],
  getInvoiceByMonth: async () => ({
    id: INV,
    cardId: CARD,
    referenceMonth: "2026-12-01",
    dueDate: "2026-12-09",
    cardClosingDay: 2,
    status: "current",
    totalCents: appTotal,
    paidCents: 0,
  }),
}));

import { analyzeInvoicePdf } from "./analyze-invoice";

const asc = (xs: number[]) => [...xs].sort((a, b) => a - b);

describe("aceite: caso real de dezembro/2026", () => {
  beforeEach(() => {
    extract.mockReset();
    propose.mockReset();
    save.mockReset();
    save.mockResolvedValue({ id: "prop1", expiresAt: new Date() });
    extract.mockResolvedValue({
      statementTotalCents: PDF_AMOUNTS.reduce((a, b) => a + b, 0),
      dueDate: "2026-12-09",
      lines: PDF_AMOUNTS.map((amountCents) => ({
        date: "2026-11-05",
        description: "Linha do PDF",
        amountCents,
        installmentNumber: null,
        installmentTotal: null,
        cardLast4: null,
        kind: "purchase",
      })),
    });
  });

  it("acha a diferença de 50.592 e as linhas certas, sem tocar em outro cartão", async () => {
    let seen: ProposeInput | undefined;
    propose.mockImplementation(async (input: ProposeInput) => {
      seen = input;
      const foreign: Operation = {
        id: "x1",
        type: "delete",
        transactionId: OTHER_CARD_TX,
        reason: "r",
        evidence: "e",
      };
      return { operations: [foreign], notes: [] };
    });

    const r = await analyzeInvoicePdf({
      userId: "u1",
      cardId: CARD,
      invoiceId: INV,
      pdf: new Uint8Array([1]),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary.appTotalCents - (r.summary.statementTotalCents ?? 0)).toBe(50592);
    expect(asc(seen!.match.onlyPdf.map((l) => l.amountCents))).toEqual(asc(PDF_ONLY));
    expect(asc(seen!.match.onlyApp.map((t) => t.amountCents))).toEqual(asc(APP_ONLY));
    expect(r.summary.operations).toHaveLength(0);
    expect(r.summary.notes.join(" ")).toContain("x1");
  });
});
