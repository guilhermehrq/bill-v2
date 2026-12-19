import { describe, expect, it } from "vitest";
import type { PluggyTransaction } from "./pluggy-client";
import { entryHash, normalizeTransaction, toBillDate } from "./normalize";

const ctx = { accountKey: "acc-1" };

function tx(over: Partial<PluggyTransaction> = {}): PluggyTransaction {
  return {
    id: "t1",
    description: "PG *IFOOD",
    amount: 10,
    date: "2026-12-10T00:00:00.000Z",
    type: "DEBIT",
    status: "POSTED",
    category: null,
    merchant: null,
    ...over,
  };
}

describe("toBillDate", () => {
  it("00:00:00Z é data de calendário", () => {
    expect(toBillDate("2026-12-10T00:00:00.000Z")).toBe("2026-12-10");
  });
  it("outro horário converte de UTC para GMT-3", () => {
    expect(toBillDate("2026-12-10T02:30:00.000Z")).toBe("2026-12-09");
    expect(toBillDate("2026-12-10T15:00:00.000Z")).toBe("2026-12-10");
  });
});

describe("normalizeTransaction", () => {
  it("cartão DEBIT com valor 90.4 vira saída de 9040", () => {
    const e = normalizeTransaction(tx({ amount: 90.4 }), ctx);
    expect(e.direction).toBe("out");
    expect(e.amountCents).toBe(9040);
  });
  it("cartão CREDIT com valor negativo é entrada (pagamento)", () => {
    const e = normalizeTransaction(tx({ type: "CREDIT", amount: -500 }), ctx);
    expect(e.direction).toBe("in");
    expect(e.amountCents).toBe(50000);
  });
  it("conta CREDIT positivo é entrada", () => {
    expect(normalizeTransaction(tx({ type: "CREDIT", amount: 12.34 }), ctx)).toMatchObject({
      direction: "in",
      amountCents: 1234,
    });
  });
  it("parcela 2/12 com date igual a purchaseDate usa a data prevista um mês depois", () => {
    const e = normalizeTransaction(
      tx({
        date: "2026-11-05T00:00:00.000Z",
        creditCardMetadata: {
          installmentNumber: 2,
          totalInstallments: 12,
          purchaseDate: "2026-11-05T00:00:00.000Z",
        },
      }),
      ctx,
    );
    expect(e.date).toBe("2026-11-05");
    expect(e.purchaseDate).toBe("2026-11-05");
    expect(e.effectiveDate).toBe("2026-12-05");
    expect([e.installmentNumber, e.installmentTotal]).toEqual([2, 12]);
  });
  it("31/01 + 1 mês preserva o fim de mês (28/02)", () => {
    const e = normalizeTransaction(
      tx({
        date: "2027-01-31T00:00:00.000Z",
        creditCardMetadata: {
          installmentNumber: 2,
          totalInstallments: 3,
          purchaseDate: "2027-01-31T00:00:00.000Z",
        },
      }),
      ctx,
    );
    expect(e.effectiveDate).toBe("2027-02-28");
  });
  it("parcela 1/12 mantém effectiveDate = date", () => {
    const e = normalizeTransaction(
      tx({
        creditCardMetadata: {
          installmentNumber: 1,
          totalInstallments: 12,
          purchaseDate: "2026-12-10T00:00:00.000Z",
        },
      }),
      ctx,
    );
    expect(e.effectiveDate).toBe("2026-12-10");
  });
  it("parcela k>1 com data própria (diferente da compra) mantém a data", () => {
    const e = normalizeTransaction(
      tx({
        date: "2026-12-05T00:00:00.000Z",
        creditCardMetadata: {
          installmentNumber: 2,
          totalInstallments: 3,
          purchaseDate: "2026-11-05T00:00:00.000Z",
        },
      }),
      ctx,
    );
    expect(e.effectiveDate).toBe("2026-12-05");
  });
  it("sem creditCardMetadata as parcelas são null", () => {
    const e = normalizeTransaction(tx(), ctx);
    expect([e.installmentNumber, e.installmentTotal, e.purchaseDate]).toEqual([null, null, null]);
  });
  it("fingerprint ignora o id e muda com o valor", () => {
    const a = normalizeTransaction(tx({ id: "a" }), ctx).fingerprint;
    expect(normalizeTransaction(tx({ id: "b" }), ctx).fingerprint).toBe(a);
    expect(normalizeTransaction(tx({ amount: 11 }), ctx).fingerprint).not.toBe(a);
  });
});

describe("entryHash", () => {
  it("muda com o bankStatus", () => {
    const a = normalizeTransaction(tx({ status: "PENDING" }), ctx);
    const b = normalizeTransaction(tx({ status: "POSTED" }), ctx);
    expect(entryHash(a)).not.toBe(entryHash(b));
    expect(entryHash(a)).toBe(entryHash({ ...a }));
  });
});
