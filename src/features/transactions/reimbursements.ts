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

export type AllocationDraft = {
  expenseTransactionId: string;
  categoryId: string | null;
  amountCents: number;
};

// Enforces spec invariants 1 and 2 over a set of allocations belonging to ONE
// reimbursement. expenseSplitsById maps each referenced expense id to its
// category splits. Returns a human-readable error (pt-BR) on the first failure.
export function validateAllocations(input: {
  reimbursementAmountCents: number;
  allocations: AllocationDraft[];
  expenseSplitsById: Record<string, CategoryAmount[]>;
}): { ok: true } | { ok: false; error: string } {
  const total = input.allocations.reduce((s, a) => s + a.amountCents, 0);
  if (total > input.reimbursementAmountCents) {
    return { ok: false, error: "A soma dos reembolsos não pode ultrapassar o valor que entrou." };
  }
  const key = (id: string | null) => id ?? "__null__";
  // Sum allocations per (expense, category) and compare to that category's split.
  const perCell = new Map<string, number>();
  for (const a of input.allocations) {
    const k = `${a.expenseTransactionId}:${key(a.categoryId)}`;
    perCell.set(k, (perCell.get(k) ?? 0) + a.amountCents);
  }
  for (const [k, amount] of perCell) {
    const [expenseId, catKey] = k.split(":");
    const splits = input.expenseSplitsById[expenseId!] ?? [];
    const split = splits.find((s) => key(s.categoryId) === catKey);
    if (!split) {
      return { ok: false, error: "Categoria escolhida não existe nessa despesa." };
    }
    if (amount > split.amountCents) {
      return {
        ok: false,
        error: "O abatimento não pode ser maior do que o gasto nessa categoria da despesa.",
      };
    }
  }
  return { ok: true };
}

export type ExpenseLink = {
  reimbursementTransactionId: string;
  categoryId: string | null;
  amountCents: number;
};

// Validates reimbursement links edited from the EXPENSE side (one expense, many
// reimbursements). Enforces:
//  (inv 2) per category: sum of links for a category <= that category's split on the expense;
//          and a link's category must exist on the expense.
//  (inv 1) per reimbursement: allocations already on OTHER expenses + the new links here
//          must not exceed that reimbursement's amount.
export function validateExpenseReimbursements(input: {
  expenseSplits: CategoryAmount[];
  links: ExpenseLink[];
  reimbursementAmountById: Record<string, number>;
  otherAllocatedByReimbursement: Record<string, number>;
}): { ok: true } | { ok: false; error: string } {
  const key = (id: string | null) => id ?? "__null__";

  // inv 2: per category vs the expense's split.
  const splitByCat = new Map<string, number>();
  for (const s of input.expenseSplits) splitByCat.set(key(s.categoryId), s.amountCents);
  const linkByCat = new Map<string, number>();
  for (const l of input.links) {
    if (!splitByCat.has(key(l.categoryId))) {
      return { ok: false, error: "Categoria escolhida não existe nessa despesa." };
    }
    linkByCat.set(key(l.categoryId), (linkByCat.get(key(l.categoryId)) ?? 0) + l.amountCents);
  }
  for (const [cat, amount] of linkByCat) {
    if (amount > (splitByCat.get(cat) ?? 0)) {
      return {
        ok: false,
        error: "O abatimento não pode ser maior do que o gasto nessa categoria da despesa.",
      };
    }
  }

  // inv 1: per reimbursement, other-expense allocations + new links <= reimbursement amount.
  const newByReimb = new Map<string, number>();
  for (const l of input.links) {
    newByReimb.set(
      l.reimbursementTransactionId,
      (newByReimb.get(l.reimbursementTransactionId) ?? 0) + l.amountCents,
    );
  }
  for (const [reimbId, newAmount] of newByReimb) {
    const cap = input.reimbursementAmountById[reimbId] ?? 0;
    const other = input.otherAllocatedByReimbursement[reimbId] ?? 0;
    if (other + newAmount > cap) {
      return {
        ok: false,
        error: "Um dos reembolsos não tem saldo suficiente para cobrir esse vínculo.",
      };
    }
  }

  return { ok: true };
}
