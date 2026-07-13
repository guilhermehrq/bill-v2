// Layered budget projection.
//
// A category's month-end spend is projected as:
//   projected = paidCommitted + unpaidCommitted + projectedVariable
//
// where the *committed* part (recurrences + installments) is already known —
// it's taken at face value from paid and not-yet-paid transactions — and only
// the *variable* (discretionary) part is estimated. For the variable part we
// blend the current month's run-rate with the category's typical variable
// spend from history, weighted by how far into the month we are:
//
//   w             = daysElapsed / daysInMonth
//   runRate       = paidVariable / daysElapsed * daysInMonth
//   blendVariable = w · runRate + (1 − w) · histVariable
//
// Early in the month w is small, so we lean on history (killing the wild
// run-rate swings of the first days); late in the month w → 1, so we trust
// what actually happened. Without enough history we fall back to pure
// run-rate and suppress the prediction during the noisy early days.

export type ProjectionInput = {
  budgetCents: number;
  paidCommittedCents: number;
  paidVariableCents: number;
  unpaidCommittedCents: number;
  unpaidVariableCents: number;
  // Median of the category's monthly *variable* spend over prior closed months.
  // null when there isn't enough history to anchor on.
  histVariableCents: number | null;
  histMonthsSampled: number;
  daysElapsed: number;
  daysInMonth: number;
};

// "none" → don't surface a prediction (closed month, or too noisy to trust).
// "low"  → run-rate only, no historical anchor.
// "high" → blended with history.
export type ProjectionConfidence = "none" | "low" | "high";

export type ProjectionResult = {
  projectedCents: number;
  willOverrun: boolean;
  projectedOverCents: number;
  confidence: ProjectionConfidence;
};

// Minimum months of history before we trust the historical anchor.
export const MIN_HISTORY_MONTHS = 3;
// Below this many days elapsed, a run-rate with no historical anchor is too
// volatile to show (day 1 would multiply by ~30).
export const EARLY_MONTH_DAYS = 7;

export function computeProjection(input: ProjectionInput): ProjectionResult {
  const {
    budgetCents,
    paidCommittedCents,
    paidVariableCents,
    unpaidCommittedCents,
    unpaidVariableCents,
    histVariableCents,
    histMonthsSampled,
    daysElapsed,
    daysInMonth,
  } = input;

  const knownTotal =
    paidCommittedCents + paidVariableCents + unpaidCommittedCents + unpaidVariableCents;

  // Closed month (or no run-rate window): the projection is just what's known.
  // We don't predict an overrun here — the actual "estourado" state already
  // reflects reality.
  if (daysElapsed <= 0 || daysElapsed >= daysInMonth) {
    return {
      projectedCents: Math.max(0, knownTotal),
      willOverrun: false,
      projectedOverCents: 0,
      confidence: "none",
    };
  }

  const hasHistory = histVariableCents !== null && histMonthsSampled >= MIN_HISTORY_MONTHS;
  const w = Math.min(1, Math.max(0, daysElapsed / daysInMonth));
  const runRateVariable = (paidVariableCents / daysElapsed) * daysInMonth;
  const blendVariable = hasHistory
    ? w * runRateVariable + (1 - w) * (histVariableCents as number)
    : runRateVariable;

  // Never project below what's already known to happen (spent + scheduled).
  const projVariable = Math.max(paidVariableCents + unpaidVariableCents, blendVariable);

  const projected = Math.round(paidCommittedCents + unpaidCommittedCents + projVariable);
  const willOverrun = budgetCents > 0 && projected > budgetCents;
  const projectedOverCents = Math.max(0, projected - budgetCents);

  // With no historical anchor, the early-month run-rate is noise — suppress it.
  const suppressed = !hasHistory && daysElapsed < EARLY_MONTH_DAYS;
  const confidence: ProjectionConfidence = suppressed ? "none" : hasHistory ? "high" : "low";

  return {
    projectedCents: projected,
    willOverrun: confidence === "none" ? false : willOverrun,
    projectedOverCents: confidence === "none" ? 0 : projectedOverCents,
    confidence,
  };
}

// Median that ignores absent months (mirrors the income-median approach in the
// forecast feature). Returns null for an empty sample.
export function medianOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}
