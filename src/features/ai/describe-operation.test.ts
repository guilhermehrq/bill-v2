import { describe, expect, it } from "vitest";
import { describeChange } from "./describe-operation";
import type { StoredOperation } from "./schemas";

const base = { reason: "r", evidence: "e", risk: "normal", riskLabel: null, effectCents: 0 };
const before = { description: "Mercado", amountCents: 1000 };

describe("describeChange", () => {
  it("update só de categoria não termina vazio", () => {
    const op = {
      ...base,
      id: "1",
      type: "update",
      transactionId: "t",
      changes: { categories: [{ categoryId: "c1", amountCents: 1000 }] },
      before,
    } as unknown as StoredOperation;
    expect(describeChange(op, { category: () => "Mercado" })).toMatch(/categoria.*Mercado/i);
  });

  it("mudança de fatura diz para qual", () => {
    const op = {
      ...base,
      id: "1",
      type: "update",
      transactionId: "t",
      changes: { invoiceId: "i2" },
      before,
    } as unknown as StoredOperation;
    expect(describeChange(op, { invoice: () => "01/2027" })).toMatch(/fatura 01\/2027/);
  });

  it("criar mostra descrição e categoria", () => {
    const op = {
      ...base,
      id: "1",
      type: "create",
      fields: {
        description: "Farmácia",
        amountCents: 2500,
        kind: "expense",
        date: "2026-12-03",
        invoiceId: "i",
        categoryId: "c1",
      },
      before: null,
    } as unknown as StoredOperation;
    const text = describeChange(op, { category: () => "Saúde" });
    expect(text).toMatch(/Farmácia/);
    expect(text).toMatch(/Saúde/);
  });
});
