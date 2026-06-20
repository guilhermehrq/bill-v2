import { describe, expect, it } from "vitest";
import { createIncomeOrExpenseSchema, reimbursementAllocationsInputSchema } from "./schemas";

const base = {
  type: "expense" as const,
  accountId: "11111111-1111-1111-1111-111111111111",
  description: "Compra",
  amountCents: 1000,
  date: "2026-06-20",
  tags: [],
};

describe("createIncomeOrExpenseSchema categories", () => {
  it("accepts a single category covering the total", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [{ categoryId: null, amountCents: 1000 }],
    });
    expect(r.success).toBe(true);
  });
  it("accepts a split that sums to the total", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 600 },
        { categoryId: "33333333-3333-3333-3333-333333333333", amountCents: 400 },
      ],
    });
    expect(r.success).toBe(true);
  });
  it("rejects when the split sum != total", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 600 },
        { categoryId: "33333333-3333-3333-3333-333333333333", amountCents: 300 },
      ],
    });
    expect(r.success).toBe(false);
  });
  it("rejects duplicate categories", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 500 },
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 500 },
      ],
    });
    expect(r.success).toBe(false);
  });
  it("rejects null category when splitting (2+ rows)", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: null, amountCents: 500 },
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 500 },
      ],
    });
    expect(r.success).toBe(false);
  });
});

describe("reimbursementAllocationsInputSchema", () => {
  const reimbId = "44444444-4444-4444-4444-444444444444";
  const expId = "55555555-5555-5555-5555-555555555555";

  it("accepts valid allocations", () => {
    const r = reimbursementAllocationsInputSchema.safeParse({
      reimbursementTransactionId: reimbId,
      allocations: [{ expenseTransactionId: expId, categoryId: null, amountCents: 500 }],
    });
    expect(r.success).toBe(true);
  });

  it("rejects non-positive amounts", () => {
    const r = reimbursementAllocationsInputSchema.safeParse({
      reimbursementTransactionId: reimbId,
      allocations: [{ expenseTransactionId: expId, categoryId: null, amountCents: 0 }],
    });
    expect(r.success).toBe(false);
  });

  it("accepts an empty allocations array (clearing all links)", () => {
    const r = reimbursementAllocationsInputSchema.safeParse({
      reimbursementTransactionId: reimbId,
      allocations: [],
    });
    expect(r.success).toBe(true);
  });
});
