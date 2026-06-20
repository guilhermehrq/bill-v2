export type CategoryAmount = { categoryId: string | null; amountCents: number };
export type ReimbursementMode = "net" | "gross";

// Subtracts reimbursement allocations from category splits when mode is "net".
// Allocations are matched to splits by categoryId (null matches null). Each
// category is clamped at 0 defensively; invariant 2 already guarantees an
// allocation never exceeds its split.
export function applyReimbursements(
  splits: CategoryAmount[],
  allocations: CategoryAmount[],
  mode: ReimbursementMode,
): { byCategory: CategoryAmount[]; totalCents: number } {
  if (mode === "gross") {
    return { byCategory: splits, totalCents: splits.reduce((s, c) => s + c.amountCents, 0) };
  }
  const key = (id: string | null) => id ?? "__null__";
  const deduction = new Map<string, number>();
  for (const a of allocations) {
    deduction.set(key(a.categoryId), (deduction.get(key(a.categoryId)) ?? 0) + a.amountCents);
  }
  const byCategory = splits.map((s) => ({
    categoryId: s.categoryId,
    amountCents: Math.max(0, s.amountCents - (deduction.get(key(s.categoryId)) ?? 0)),
  }));
  return { byCategory, totalCents: byCategory.reduce((s, c) => s + c.amountCents, 0) };
}

export function sumAllocations(allocations: { amountCents: number }[]): number {
  return allocations.reduce((s, a) => s + a.amountCents, 0);
}
