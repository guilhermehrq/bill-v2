import type { SplitInput } from "@/features/transactions/split-amounts";

/**
 * Reescala as divisões de categoria proporcionalmente ao valor atual, fechando
 * exatamente em `newAmountCents`. O resto vai para a maior divisão.
 */
export function rescaleSplits(splits: SplitInput[], newAmountCents: number): SplitInput[] {
  const current = splits.reduce((acc, s) => acc + s.amountCents, 0);
  if (splits.length === 0 || current <= 0) {
    throw new Error("Não foi possível reescalar as divisões");
  }

  const scaled = splits.map((s) => ({
    categoryId: s.categoryId,
    amountCents: Math.floor((s.amountCents * newAmountCents) / current),
  }));
  const remainder = newAmountCents - scaled.reduce((acc, s) => acc + s.amountCents, 0);

  let largest = 0;
  splits.forEach((s, i) => {
    if (s.amountCents > (splits[largest]?.amountCents ?? 0)) largest = i;
  });
  const target = scaled[largest];
  if (target) target.amountCents += remainder;

  if (scaled.some((s) => s.amountCents <= 0)) {
    throw new Error("Não foi possível reescalar as divisões");
  }
  return scaled;
}
