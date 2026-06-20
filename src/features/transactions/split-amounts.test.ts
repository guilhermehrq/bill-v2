import { describe, expect, it } from "vitest";
import { splitEvenly, buildInstallmentSplits } from "./split-amounts";

describe("splitEvenly", () => {
  it("divides evenly when divisible", () => {
    expect(splitEvenly(1000, 4)).toEqual([250, 250, 250, 250]);
  });
  it("puts the remainder on the first parts", () => {
    expect(splitEvenly(1001, 4)).toEqual([251, 250, 250, 250]);
    expect(splitEvenly(1003, 4)).toEqual([251, 251, 251, 250]);
  });
  it("handles a single part", () => {
    expect(splitEvenly(999, 1)).toEqual([999]);
  });
  it("always sums to the total", () => {
    const parts = splitEvenly(12345, 7);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(12345);
    expect(parts).toHaveLength(7);
  });
});

describe("buildInstallmentSplits", () => {
  it("keeps per-category and per-installment sums exact", () => {
    const cats = [
      { categoryId: "a", amountCents: 6000 },
      { categoryId: "b", amountCents: 4000 },
    ];
    const result = buildInstallmentSplits(cats, 3);
    expect(result).toHaveLength(3);
    // per-installment amount = sum of its splits
    for (const inst of result) {
      expect(inst.amountCents).toBe(inst.splits.reduce((s, x) => s + x.amountCents, 0));
    }
    // grand total preserved
    const grand = result.reduce((s, i) => s + i.amountCents, 0);
    expect(grand).toBe(10000);
    // per-category total preserved
    const totalA = result
      .flatMap((i) => i.splits)
      .filter((s) => s.categoryId === "a")
      .reduce((s, x) => s + x.amountCents, 0);
    const totalB = result
      .flatMap((i) => i.splits)
      .filter((s) => s.categoryId === "b")
      .reduce((s, x) => s + x.amountCents, 0);
    expect(totalA).toBe(6000);
    expect(totalB).toBe(4000);
  });

  it("omits zero-valued slices (respects CHECK > 0)", () => {
    // 1 cent across 3 installments for one category → only first installment gets it
    const result = buildInstallmentSplits([{ categoryId: "a", amountCents: 1 }], 3);
    const nonZero = result.flatMap((i) => i.splits);
    expect(nonZero).toHaveLength(1);
    expect(nonZero[0]!).toEqual({ categoryId: "a", amountCents: 1 });
    expect(result[0]!.amountCents).toBe(1);
    expect(result[1]!.amountCents).toBe(0);
  });

  it("single installment returns the categories unchanged", () => {
    const cats = [
      { categoryId: "a", amountCents: 700 },
      { categoryId: null, amountCents: 300 },
    ];
    const result = buildInstallmentSplits(cats, 1);
    expect(result).toHaveLength(1);
    expect(result[0]!.amountCents).toBe(1000);
    expect(result[0]!.splits).toEqual(cats);
  });
});
