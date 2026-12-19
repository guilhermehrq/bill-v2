import { describe, expect, it } from "vitest";
import { detectSpecialCase, type SpecialCtx, type SpecialEntry } from "./special-cases";

const entry = (over: Partial<SpecialEntry> = {}): SpecialEntry => ({
  id: "e1",
  accountId: "acc-A",
  creditCardId: null,
  amountCents: 789322,
  direction: "out",
  effectiveDate: "2026-12-07",
  descriptionRaw: "PAGAMENTO",
  merchantKey: "pagamento",
  installmentNumber: null,
  installmentTotal: null,
  ...over,
});

const ctx = (over: Partial<SpecialCtx> = {}): SpecialCtx => ({
  invoices: [],
  manualPayments: [],
  counterEntries: [],
  recentCardPurchases: [],
  hasLinkCandidate: false,
  ...over,
});

const invoice = (over = {}) => ({
  invoiceId: "inv-1",
  cardId: "card-1",
  outstandingCents: 789322,
  dueDate: "2026-12-10",
  ...over,
});

describe("pagamento de fatura — par do cartão", () => {
  const credit = (over = {}) => ({
    id: "c1",
    accountId: null,
    creditCardId: "card-1",
    amountCents: 789322,
    direction: "in" as const,
    effectiveDate: "2026-12-08",
    descriptionRaw: "PAGAMENTO RECEBIDO",
    ...over,
  });

  it("payInvoice carrega o crédito pendente do mesmo cartão para ser resolvido junto", () => {
    const r = detectSpecialCase(
      entry(),
      ctx({ invoices: [invoice()], counterEntries: [credit()] }),
    );
    expect(r).toEqual({ action: "payInvoice", invoiceId: "inv-1", pairEntryId: "c1" });
  });

  it("crédito de outro cartão ou de outro valor não é o par", () => {
    const r = detectSpecialCase(
      entry(),
      ctx({
        invoices: [invoice()],
        counterEntries: [credit({ creditCardId: "card-2" }), credit({ id: "c2", amountCents: 1 })],
      }),
    );
    expect(r).toEqual({ action: "payInvoice", invoiceId: "inv-1" });
  });
});

describe("pagamento de fatura", () => {
  it("saída igual ao saldo da fatura vencendo em 3 dias → payInvoice", () => {
    expect(detectSpecialCase(entry(), ctx({ invoices: [invoice()] }))).toEqual({
      action: "payInvoice",
      invoiceId: "inv-1",
    });
  });

  it("com pagamento manual pagamento-fatura existente traz linkToTransactionId", () => {
    const r = detectSpecialCase(
      entry(),
      ctx({
        invoices: [invoice()],
        manualPayments: [
          { id: "tx-9", accountId: "acc-A", amountCents: 789322, date: "2026-12-07" },
        ],
      }),
    );
    expect(r).toEqual({ action: "payInvoice", invoiceId: "inv-1", linkToTransactionId: "tx-9" });
  });

  it("valor 100 acima do saldo → invoiceShort, e não payInvoice", () => {
    const r = detectSpecialCase(entry({ amountCents: 799322 }), ctx({ invoices: [invoice()] }));
    expect(r).toEqual({ action: "invoiceShort", invoiceId: "inv-1", missingCents: 10000 });
  });

  it("vencimento a mais de 5 dias não casa", () => {
    expect(
      detectSpecialCase(entry(), ctx({ invoices: [invoice({ dueDate: "2026-12-20" })] })),
    ).toBeNull();
  });

  it("pagamento parcial com descrição de fatura → payInvoice", () => {
    const r = detectSpecialCase(
      entry({
        amountCents: 300000,
        descriptionRaw: "PAGAMENTO FATURA ITAU",
        merchantKey: "fatura itau",
      }),
      ctx({ invoices: [invoice()] }),
    );
    expect(r).toMatchObject({ action: "payInvoice", invoiceId: "inv-1" });
  });

  it("crédito no cartão com o valor do pagamento → ignorePayment ligado ao par", () => {
    const credit = entry({
      id: "e-card",
      accountId: null,
      creditCardId: "card-1",
      direction: "in",
    });
    const r = detectSpecialCase(
      credit,
      ctx({
        counterEntries: [
          {
            id: "e-acc",
            accountId: "acc-A",
            creditCardId: null,
            amountCents: 789322,
            direction: "out",
            effectiveDate: "2026-12-07",
            descriptionRaw: "PAGAMENTO",
          },
        ],
      }),
    );
    expect(r).toEqual({ action: "ignorePayment", pairEntryId: "e-acc" });
  });
});

describe("transferência", () => {
  const out = entry({
    id: "eA",
    amountCents: 50000,
    descriptionRaw: "PIX",
    merchantKey: "x",
    effectiveDate: "2026-12-10",
  });
  const inn = (days: string) => ({
    id: "eB",
    accountId: "acc-B",
    creditCardId: null,
    amountCents: 50000,
    direction: "in" as const,
    effectiveDate: days,
    descriptionRaw: "PIX",
  });

  it("saída na conta A e entrada na conta B no dia seguinte → transfer com par cruzado", () => {
    expect(detectSpecialCase(out, ctx({ counterEntries: [inn("2026-12-11")] }))).toEqual({
      action: "transfer",
      pairEntryId: "eB",
      destinationAccountId: "acc-B",
    });
    const other = entry({ ...inn("2026-12-11"), merchantKey: "x" });
    const back = detectSpecialCase(other, ctx({ counterEntries: [{ ...out }] }));
    expect(back).toMatchObject({ action: "transfer", pairEntryId: "eA" });
  });

  it("mesmo par com 3 dias de diferença → null", () => {
    expect(detectSpecialCase(out, ctx({ counterEntries: [inn("2026-12-13")] }))).toBeNull();
  });

  it("só um lado vinculado, com descrição de transferência → transfer sem destino", () => {
    const r = detectSpecialCase(
      entry({ amountCents: 50000, descriptionRaw: "TRANSFERENCIA ENVIADA", merchantKey: "" }),
      ctx(),
    );
    expect(r).toEqual({ action: "transfer", pairEntryId: null, destinationAccountId: null });
  });

  it("PIX comum sem par não vira transferência", () => {
    expect(
      detectSpecialCase(entry({ amountCents: 50000, descriptionRaw: "PIX ENVIADO Maria" }), ctx()),
    ).toBeNull();
  });

  it("não faz par entre dois cartões nem com o mesmo destino", () => {
    const same = { ...inn("2026-12-10"), accountId: "acc-A" };
    expect(detectSpecialCase(out, ctx({ counterEntries: [same] }))).toBeNull();
  });
});

describe("estorno e parcelas", () => {
  const card = (over: Partial<SpecialEntry> = {}) =>
    entry({
      accountId: null,
      creditCardId: "card-1",
      merchantKey: "padaria x",
      descriptionRaw: "PADARIA X",
      ...over,
    });

  it("crédito de R$ 90,40 no cartão com compra igual de 5 dias atrás → createRefund", () => {
    const r = detectSpecialCase(
      card({ direction: "in", amountCents: 9040, effectiveDate: "2026-12-10" }),
      ctx({
        recentCardPurchases: [
          { id: "p1", amountCents: 9040, date: "2026-12-05", description: "Padaria X" },
        ],
      }),
    );
    expect(r).toEqual({ action: "createRefund", likelyPurchaseId: "p1" });
  });

  it("crédito sem compra parecida → null", () => {
    expect(
      detectSpecialCase(
        card({ direction: "in", amountCents: 9040 }),
        ctx({
          recentCardPurchases: [
            { id: "p1", amountCents: 9040, date: "2026-12-05", description: "Aluguel" },
          ],
        }),
      ),
    ).toBeNull();
  });

  it("parcela 1/6 sem vínculo → createInstallments", () => {
    expect(detectSpecialCase(card({ installmentNumber: 1, installmentTotal: 6 }), ctx())).toEqual({
      action: "createInstallments",
      from: 1,
      total: 6,
    });
  });

  it("parcela 3/6 sem vínculo → createOneInstallment e oferece o resto", () => {
    expect(detectSpecialCase(card({ installmentNumber: 3, installmentTotal: 6 }), ctx())).toEqual({
      action: "createOneInstallment",
      offerRest: { from: 4, total: 6 },
    });
  });

  it("última parcela não oferece o resto", () => {
    expect(detectSpecialCase(card({ installmentNumber: 6, installmentTotal: 6 }), ctx())).toEqual({
      action: "createOneInstallment",
      offerRest: null,
    });
  });

  it("havendo candidato de vínculo, parcela, transferência e estorno cedem", () => {
    expect(
      detectSpecialCase(
        card({ installmentNumber: 1, installmentTotal: 6 }),
        ctx({ hasLinkCandidate: true }),
      ),
    ).toBeNull();
  });

  it("compra comum sem nada → null", () => {
    expect(detectSpecialCase(card({ amountCents: 1234 }), ctx())).toBeNull();
  });
});
