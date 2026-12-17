import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/features/transactions/category-splits", () => ({
  insertSplits: vi.fn(),
  primaryCategoryId: vi.fn(),
}));

import { validateInstallmentRowInput } from "./installment-row";

const base = {
  amountCents: 3000,
  categories: [
    { categoryId: "a", amountCents: 1000 },
    { categoryId: "b", amountCents: 2000 },
  ],
  installmentNumber: 3,
  installmentTotal: 5,
};

describe("validateInstallmentRowInput", () => {
  it("aceita 3/5 com divisões fechando", () => {
    expect(() => validateInstallmentRowInput(base)).not.toThrow();
  });

  it("rejeita parcela fora de 1..total", () => {
    expect(() => validateInstallmentRowInput({ ...base, installmentNumber: 6 })).toThrow();
    expect(() => validateInstallmentRowInput({ ...base, installmentNumber: 0 })).toThrow();
  });

  it("rejeita valor zero", () => {
    expect(() =>
      validateInstallmentRowInput({ ...base, amountCents: 0, categories: [] }),
    ).toThrow();
  });

  it("rejeita soma das divisões diferente do valor", () => {
    expect(() => validateInstallmentRowInput({ ...base, amountCents: 3001 })).toThrow();
  });
});
