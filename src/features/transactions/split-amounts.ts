export type SplitInput = { categoryId: string | null; amountCents: number };

// Divide totalCents into `parts` integers summing exactly to total.
// Remainder goes to the first parts — matches the existing installment logic.
export function splitEvenly(totalCents: number, parts: number): number[] {
  const base = Math.floor(totalCents / parts);
  const remainder = totalCents - base * parts;
  return Array.from({ length: parts }, (_, i) => (i < remainder ? base + 1 : base));
}

// For each category, distribute its slice across N installments. Then each
// installment's amount is the sum of its category pieces. Pieces that round to
// 0 are dropped (the splits table forbids amount_cents = 0).
export function buildInstallmentSplits(
  categories: SplitInput[],
  installmentTotal: number,
): { amountCents: number; splits: SplitInput[] }[] {
  const perCategory = categories.map((c) => ({
    categoryId: c.categoryId,
    pieces: splitEvenly(c.amountCents, installmentTotal),
  }));

  return Array.from({ length: installmentTotal }, (_, i) => {
    const splits = perCategory
      .map((c) => ({ categoryId: c.categoryId, amountCents: c.pieces[i]! }))
      .filter((s) => s.amountCents > 0);
    const amountCents = splits.reduce((s, x) => s + x.amountCents, 0);
    return { amountCents, splits };
  });
}
