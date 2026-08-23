import { describe, expect, it } from "vitest";
import { computeProjection, medianOrNull, type ProjectionInput } from "./projection";

const base: ProjectionInput = {
  budgetCents: 100_000, // R$ 1.000
  paidCommittedCents: 0,
  paidVariableCents: 0,
  unpaidCommittedCents: 0,
  unpaidVariableCents: 0,
  histVariableCents: null,
  histMonthsSampled: 0,
  daysElapsed: 15,
  daysInMonth: 30,
};

describe("medianOrNull", () => {
  it("returns null for an empty sample", () => {
    expect(medianOrNull([])).toBeNull();
  });

  it("returns the middle value for odd counts", () => {
    expect(medianOrNull([300, 100, 200])).toBe(200);
  });

  it("averages the two middle values for even counts", () => {
    expect(medianOrNull([100, 200, 300, 400])).toBe(250);
  });

  it("is robust to a single outlier month", () => {
    // The high month (13th salary style) doesn't drag the median.
    expect(medianOrNull([100, 110, 120, 5000])).toBe(115);
  });
});

describe("computeProjection", () => {
  it("does not project on a closed month (daysElapsed >= daysInMonth)", () => {
    const r = computeProjection({
      ...base,
      daysElapsed: 30,
      paidVariableCents: 200_000,
    });
    expect(r.confidence).toBe("none");
    expect(r.willOverrun).toBe(false);
    expect(r.projectedCents).toBe(200_000);
  });

  it("suppresses the prediction early in the month without history", () => {
    // Day 3, R$ 500 spent already, no history — pure run-rate would scream
    // overrun (500/3*30 = 5000), but we suppress that noise.
    const r = computeProjection({
      ...base,
      daysElapsed: 3,
      paidVariableCents: 50_000,
    });
    expect(r.confidence).toBe("none");
    expect(r.willOverrun).toBe(false);
  });

  it("uses run-rate (low confidence) mid-month without history", () => {
    // Day 15, R$ 600 variable spent -> run-rate 1200 > 1000 budget.
    const r = computeProjection({
      ...base,
      daysElapsed: 15,
      paidVariableCents: 60_000,
    });
    expect(r.confidence).toBe("low");
    expect(r.projectedCents).toBe(120_000);
    expect(r.willOverrun).toBe(true);
    expect(r.projectedOverCents).toBe(20_000);
  });

  it("takes committed spend at face value, not extrapolated", () => {
    // A fixed R$ 900 rent paid on day 2. Pure run-rate would project
    // 900/2*30 = 13.500 and cry overrun; committed is taken as-is.
    const r = computeProjection({
      ...base,
      daysElapsed: 2,
      paidCommittedCents: 90_000,
      histVariableCents: 0,
      histMonthsSampled: 6,
    });
    expect(r.projectedCents).toBe(90_000);
    expect(r.willOverrun).toBe(false);
  });

  it("adds known unpaid committed to the projection", () => {
    // R$ 400 paid committed + R$ 700 scheduled (unpaid) committed = 1100 > 1000.
    const r = computeProjection({
      ...base,
      daysElapsed: 10,
      paidCommittedCents: 40_000,
      unpaidCommittedCents: 70_000,
      histVariableCents: 0,
      histMonthsSampled: 6,
    });
    expect(r.projectedCents).toBe(110_000);
    expect(r.willOverrun).toBe(true);
    expect(r.projectedOverCents).toBe(10_000);
  });

  it("blends run-rate with history, leaning historical early in the month", () => {
    // Day 6 of 30 -> w = 0.2. Variable paid R$ 300 -> run-rate 1500.
    // History says R$ 500/month. Blend = 0.2*1500 + 0.8*500 = 700.
    const r = computeProjection({
      ...base,
      daysElapsed: 6,
      paidVariableCents: 30_000,
      histVariableCents: 50_000,
      histMonthsSampled: 6,
    });
    expect(r.confidence).toBe("high");
    expect(r.projectedCents).toBe(70_000);
    expect(r.willOverrun).toBe(false);
  });

  it("leans on actuals late in the month", () => {
    // Day 27 of 30 -> w = 0.9. Variable paid R$ 900 -> run-rate 1000.
    // History R$ 500. Blend = 0.9*1000 + 0.1*500 = 950.
    const r = computeProjection({
      ...base,
      daysElapsed: 27,
      paidVariableCents: 90_000,
      histVariableCents: 50_000,
      histMonthsSampled: 6,
    });
    expect(r.confidence).toBe("high");
    expect(r.projectedCents).toBe(95_000);
  });

  it("never projects below what is already known to happen", () => {
    // Already spent R$ 1.200 variable by day 28 — projection can't dip under it
    // even though the blended estimate would.
    const r = computeProjection({
      ...base,
      daysElapsed: 28,
      paidVariableCents: 120_000,
      histVariableCents: 10_000,
      histMonthsSampled: 6,
    });
    expect(r.projectedCents).toBeGreaterThanOrEqual(120_000);
  });

  it("falls back to run-rate when history is too thin", () => {
    // Only 2 months sampled (< MIN_HISTORY_MONTHS) -> ignore history.
    const r = computeProjection({
      ...base,
      daysElapsed: 15,
      paidVariableCents: 60_000,
      histVariableCents: 10_000,
      histMonthsSampled: 2,
    });
    expect(r.confidence).toBe("low");
    expect(r.projectedCents).toBe(120_000);
  });
});
