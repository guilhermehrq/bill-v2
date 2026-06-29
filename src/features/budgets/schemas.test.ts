import { describe, expect, it } from "vitest";
import { budgetCategoryTransactionsSchema } from "./schemas";

const validId = "11111111-1111-1111-1111-111111111111";

describe("budgetCategoryTransactionsSchema", () => {
  it("accepts a valid parent drill-down input", () => {
    const r = budgetCategoryTransactionsSchema.safeParse({
      categoryId: validId,
      month: "2026-06-01",
      includeChildren: true,
    });
    expect(r.success).toBe(true);
  });

  it("accepts a leaf (subcategory) input", () => {
    const r = budgetCategoryTransactionsSchema.safeParse({
      categoryId: validId,
      month: "2026-06-01",
      includeChildren: false,
    });
    expect(r.success).toBe(true);
  });

  it("rejects a non-uuid category", () => {
    const r = budgetCategoryTransactionsSchema.safeParse({
      categoryId: "not-a-uuid",
      month: "2026-06-01",
      includeChildren: true,
    });
    expect(r.success).toBe(false);
  });

  it("rejects a month that is not the first day", () => {
    const r = budgetCategoryTransactionsSchema.safeParse({
      categoryId: validId,
      month: "2026-06-15",
      includeChildren: true,
    });
    expect(r.success).toBe(false);
  });

  it("rejects a malformed month", () => {
    const r = budgetCategoryTransactionsSchema.safeParse({
      categoryId: validId,
      month: "06/2026",
      includeChildren: true,
    });
    expect(r.success).toBe(false);
  });
});
