import { describe, expect, it } from "vitest";
import { applyReimbursements, sumAllocations } from "./reimbursements";

const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

describe("applyReimbursements", () => {
  it("gross mode returns splits unchanged", () => {
    const splits = [
      { categoryId: A, amountCents: 24000 },
      { categoryId: B, amountCents: 6000 },
    ];
    const r = applyReimbursements(splits, [{ categoryId: A, amountCents: 20000 }], "gross");
    expect(r.byCategory).toEqual(splits);
    expect(r.totalCents).toBe(30000);
  });

  it("net mode subtracts allocations per category", () => {
    const splits = [
      { categoryId: A, amountCents: 24000 },
      { categoryId: B, amountCents: 6000 },
    ];
    const allocs = [
      { categoryId: A, amountCents: 20000 },
      { categoryId: B, amountCents: 2500 },
    ];
    const r = applyReimbursements(splits, allocs, "net");
    expect(r.byCategory).toEqual([
      { categoryId: A, amountCents: 4000 },
      { categoryId: B, amountCents: 3500 },
    ]);
    expect(r.totalCents).toBe(7500);
  });

  it("net mode matches null category allocations to null split", () => {
    const splits = [{ categoryId: null, amountCents: 1000 }];
    const r = applyReimbursements(splits, [{ categoryId: null, amountCents: 400 }], "net");
    expect(r.byCategory).toEqual([{ categoryId: null, amountCents: 600 }]);
    expect(r.totalCents).toBe(600);
  });

  it("net mode clamps a category at zero, never negative", () => {
    const splits = [{ categoryId: A, amountCents: 1000 }];
    const r = applyReimbursements(splits, [{ categoryId: A, amountCents: 5000 }], "net");
    expect(r.byCategory).toEqual([{ categoryId: A, amountCents: 0 }]);
    expect(r.totalCents).toBe(0);
  });

  it("sumAllocations adds amounts", () => {
    expect(sumAllocations([{ amountCents: 100 }, { amountCents: 250 }])).toBe(350);
  });
});

import { validateAllocations } from "./reimbursements";

const EXP1 = "11111111-1111-1111-1111-111111111111";

describe("validateAllocations", () => {
  const splits = {
    [EXP1]: [
      { categoryId: A, amountCents: 24000 },
      { categoryId: B, amountCents: 6000 },
    ],
  };

  it("accepts allocations within reimbursement and within each category split", () => {
    const r = validateAllocations({
      reimbursementAmountCents: 22500,
      allocations: [
        { expenseTransactionId: EXP1, categoryId: A, amountCents: 20000 },
        { expenseTransactionId: EXP1, categoryId: B, amountCents: 2500 },
      ],
      expenseSplitsById: splits,
    });
    expect(r.ok).toBe(true);
  });

  it("rejects when total allocations exceed the reimbursement amount", () => {
    const r = validateAllocations({
      reimbursementAmountCents: 10000,
      allocations: [{ expenseTransactionId: EXP1, categoryId: A, amountCents: 20000 }],
      expenseSplitsById: splits,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects when a (expense,category) allocation exceeds that category's split", () => {
    const r = validateAllocations({
      reimbursementAmountCents: 99999,
      allocations: [{ expenseTransactionId: EXP1, categoryId: B, amountCents: 7000 }],
      expenseSplitsById: splits,
    });
    expect(r.ok).toBe(false);
  });

  it("rejects an allocation to a category not present on the expense", () => {
    const r = validateAllocations({
      reimbursementAmountCents: 99999,
      allocations: [
        {
          expenseTransactionId: EXP1,
          categoryId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
          amountCents: 100,
        },
      ],
      expenseSplitsById: splits,
    });
    expect(r.ok).toBe(false);
  });
});
