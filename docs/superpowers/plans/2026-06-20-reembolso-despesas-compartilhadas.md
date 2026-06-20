# Reembolso de despesas compartilhadas — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Vincular reembolsos (entradas) às despesas que eles cobrem, por categoria, e mostrar o valor líquido (o que o usuário de fato pagou) em relatórios, orçamentos, dashboard e extrato, com toggle global líquido↔bruto.

**Architecture:** Nova tabela `reimbursement_allocations` (`reembolso → despesa → categoria → valor`, muitos↔muitos). "Ser reembolso" é derivado de ter alocações (sem flag na transação). As análises somam `transaction_category_splits` e, na visão `net`, subtraem `reimbursement_allocations` casados por `(expense_transaction_id, category_id)`. A semântica da subtração vive num helper puro testável (`applyReimbursements`) espelhado nas queries SQL.

**Tech Stack:** Next.js 15 (App Router, server actions), Drizzle ORM + Postgres (Supabase, RLS), Zod, React 19 + react-hook-form, Vitest, Playwright.

## Global Constraints

- Spec de referência: `docs/superpowers/specs/2026-06-20-reembolso-despesas-compartilhadas-design.md`.
- Valores em centavos (`amount_cents`, bigint `mode: number`). Sempre inteiros positivos nas alocações.
- Toda tabela tenant usa `tenantColumns` de `src/db/schema/_shared.ts` (`id`, `user_id`, `created_at`, `updated_at`); `user_id` tem default `auth.uid()` no SQL.
- RLS obrigatória: policy `{table}_owner_all FOR ALL USING/WITH CHECK (user_id = (SELECT auth.uid()))`, `GRANT SELECT,INSERT,UPDATE,DELETE ... TO authenticated`, e `ALTER COLUMN user_id SET DEFAULT auth.uid()`. `drizzle-kit` NÃO gera policies — adicionar à mão no SQL gerado.
- Migrações: editar schema em `src/db/schema/*.ts`, registrar em `index.ts`, rodar `pnpm db:generate`, editar o SQL gerado para incluir RLS, aplicar com `pnpm db:push` (ambiente local).
- Testes unitários ficam ao lado do código como `*.test.ts`; rodar `pnpm test`. Convenção do projeto: testar funções puras e schemas (não há testes de integração com DB para server actions) — por isso invariantes ficam em helper puro.
- Default do toggle: `reimbursement_view_mode = 'net'`.
- Idioma da UI/copy: pt-BR.

---

## Phase 1 — Núcleo puro (sem DB)

### Task 1: Helper `applyReimbursements`

**Files:**

- Create: `src/features/transactions/reimbursements.ts`
- Test: `src/features/transactions/reimbursements.test.ts`

**Interfaces:**

- Produces:
  - `type CategoryAmount = { categoryId: string | null; amountCents: number }`
  - `type ReimbursementMode = "net" | "gross"`
  - `function applyReimbursements(splits: CategoryAmount[], allocations: CategoryAmount[], mode: ReimbursementMode): { byCategory: CategoryAmount[]; totalCents: number }`
  - `function sumAllocations(allocations: { amountCents: number }[]): number`

- [ ] **Step 1: Write the failing test**

```ts
// src/features/transactions/reimbursements.test.ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test src/features/transactions/reimbursements.test.ts`
Expected: FAIL — `applyReimbursements` not exported / module not found.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/features/transactions/reimbursements.ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test src/features/transactions/reimbursements.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions/reimbursements.ts src/features/transactions/reimbursements.test.ts
git commit -m "feat(transactions): add applyReimbursements net/gross helper"
```

---

### Task 2: Invariantes de alocação (helper puro)

**Files:**

- Modify: `src/features/transactions/reimbursements.ts`
- Test: `src/features/transactions/reimbursements.test.ts`

**Interfaces:**

- Consumes: `CategoryAmount` (Task 1).
- Produces:
  - `type AllocationDraft = { expenseTransactionId: string; categoryId: string | null; amountCents: number }`
  - `function validateAllocations(input: { reimbursementAmountCents: number; allocations: AllocationDraft[]; expenseSplitsById: Record<string, CategoryAmount[]> }): { ok: true } | { ok: false; error: string }`

- [ ] **Step 1: Write the failing test**

```ts
// append to src/features/transactions/reimbursements.test.ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test src/features/transactions/reimbursements.test.ts`
Expected: FAIL — `validateAllocations` not exported.

- [ ] **Step 3: Write minimal implementation**

```ts
// append to src/features/transactions/reimbursements.ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test src/features/transactions/reimbursements.test.ts`
Expected: PASS (9 tests total).

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions/reimbursements.ts src/features/transactions/reimbursements.test.ts
git commit -m "feat(transactions): add validateAllocations invariant helper"
```

---

### Task 3: Zod schema das alocações

**Files:**

- Modify: `src/features/transactions/schemas.ts`
- Test: `src/features/transactions/schemas.test.ts`

**Interfaces:**

- Produces:
  - `allocationItem` zod object: `{ expenseTransactionId: uuid, categoryId: uuid|null, amountCents: int>0 }` (use for "from the reimbursement" side).
  - `reimbursementAllocationsInput` = `{ reimbursementTransactionId: uuid, allocations: allocationItem[] }`.
  - exported types `AllocationItem`, `ReimbursementAllocationsInput`.

- [ ] **Step 1: Write the failing test**

```ts
// append to src/features/transactions/schemas.test.ts
import { reimbursementAllocationsInputSchema } from "./schemas";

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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test src/features/transactions/schemas.test.ts`
Expected: FAIL — `reimbursementAllocationsInputSchema` not exported.

- [ ] **Step 3: Write minimal implementation**

```ts
// append to src/features/transactions/schemas.ts
export const allocationItem = z.object({
  expenseTransactionId: z.string().uuid(),
  categoryId: z.string().uuid().nullable(),
  amountCents: z.number().int().positive(),
});
export type AllocationItem = z.infer<typeof allocationItem>;

export const reimbursementAllocationsInputSchema = z.object({
  reimbursementTransactionId: z.string().uuid(),
  allocations: z.array(allocationItem).default([]),
});
export type ReimbursementAllocationsInput = z.infer<typeof reimbursementAllocationsInputSchema>;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test src/features/transactions/schemas.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions/schemas.ts src/features/transactions/schemas.test.ts
git commit -m "feat(transactions): add zod schema for reimbursement allocations"
```

---

## Phase 2 — Camada de dados

### Task 4: Tabela `reimbursement_allocations` + migração + RLS

**Files:**

- Create: `src/db/schema/reimbursement-allocations.ts`
- Modify: `src/db/schema/index.ts`
- Create: `drizzle/00XX_*.sql` (gerado por `pnpm db:generate`, depois editado)

**Interfaces:**

- Produces: drizzle table `reimbursementAllocations` exportado de `@/db/schema`.

- [ ] **Step 1: Create the schema file**

```ts
// src/db/schema/reimbursement-allocations.ts
import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { bigint, check, index, pgTable, unique, uuid } from "drizzle-orm/pg-core";
import { categories } from "./categories";
import { transactions } from "./transactions";
import { tenantColumns } from "./_shared";

export const reimbursementAllocations = pgTable(
  "reimbursement_allocations",
  {
    ...tenantColumns,
    reimbursementTransactionId: uuid("reimbursement_transaction_id")
      .notNull()
      .references((): AnyPgColumn => transactions.id, { onDelete: "cascade" }),
    expenseTransactionId: uuid("expense_transaction_id")
      .notNull()
      .references((): AnyPgColumn => transactions.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    check("chk_ra_amount_positive", sql`${t.amountCents} > 0`),
    unique("uq_ra_reimbursement_expense_category").on(
      t.reimbursementTransactionId,
      t.expenseTransactionId,
      t.categoryId,
    ),
    index("idx_ra_reimbursement").on(t.reimbursementTransactionId),
    index("idx_ra_expense").on(t.expenseTransactionId),
    index("idx_ra_category").on(t.categoryId),
  ],
);
```

- [ ] **Step 2: Register in index.ts**

Add alphabetically before `./transaction-category-splits` in `src/db/schema/index.ts`:

```ts
export * from "./reimbursement-allocations";
```

- [ ] **Step 3: Generate the migration**

Run: `pnpm db:generate`
Expected: a new `drizzle/00XX_*.sql` containing `CREATE TABLE "reimbursement_allocations" ...` plus FKs/indexes.

- [ ] **Step 4: Append RLS to the generated SQL**

At the end of the generated migration file, add (with `--> statement-breakpoint` between statements, matching `0010`):

```sql
ALTER TABLE reimbursement_allocations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON reimbursement_allocations TO authenticated;
--> statement-breakpoint
CREATE POLICY "reimbursement_allocations_owner_all" ON reimbursement_allocations
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE reimbursement_allocations ALTER COLUMN user_id SET DEFAULT auth.uid();
```

- [ ] **Step 5: Apply and verify**

Run: `pnpm db:push` (local). Then verify in Drizzle Studio or psql that the table + policy exist.
Run: `pnpm typecheck`
Expected: no type errors.

- [ ] **Step 6: Commit**

```bash
git add src/db/schema/reimbursement-allocations.ts src/db/schema/index.ts drizzle/
git commit -m "feat(db): add reimbursement_allocations table with RLS"
```

---

### Task 5: Setting `reimbursement_view_mode`

**Files:**

- Modify: `src/db/schema/_enums.ts`
- Modify: `src/db/schema/user-settings.ts`
- Modify: `src/features/settings/constants.ts`
- Modify: `src/features/settings/queries.ts`
- Create/Modify migration via `pnpm db:generate`

**Interfaces:**

- Produces:
  - enum `reimbursementViewMode` (`'net' | 'gross'`)
  - `UserSettings.reimbursementViewMode: ReimbursementViewMode`
  - `getUserSettings` returns the new field (default `'net'`)
  - exported `REIMBURSEMENT_VIEW_MODE_LABELS`

- [ ] **Step 1: Add enum**

In `src/db/schema/_enums.ts`, after `statementViewMode`:

```ts
export const reimbursementViewMode = pgEnum("reimbursement_view_mode", ["net", "gross"]);
```

- [ ] **Step 2: Add column to user_settings**

In `src/db/schema/user-settings.ts`: import `reimbursementViewMode` from `./_enums` and add, next to `statementViewMode`:

```ts
reimbursementViewMode: reimbursementViewMode("reimbursement_view_mode").default("net").notNull(),
```

- [ ] **Step 3: Extend settings constants**

In `src/features/settings/constants.ts`:

```ts
export type ReimbursementViewMode = "net" | "gross";
```

Add `reimbursementViewMode: ReimbursementViewMode;` to the `UserSettings` type, add `reimbursementViewMode: "net",` to `DEFAULT_SETTINGS`, and append:

```ts
export const REIMBURSEMENT_VIEW_MODE_LABELS: Record<
  ReimbursementViewMode,
  { label: string; short: string; description: string }
> = {
  net: {
    label: "Líquido (real)",
    short: "valor líquido",
    description:
      "Reembolsos abatem as despesas. Você vê quanto de fato pagou em cada categoria; reembolsos não entram em receitas.",
  },
  gross: {
    label: "Bruto",
    short: "valor bruto",
    description:
      "Despesas no valor cheio e reembolsos como receita. Ignora os vínculos de reembolso.",
  },
};
```

- [ ] **Step 4: Read the field in getUserSettings**

In `src/features/settings/queries.ts`: add `reimbursementViewMode: userSettings.reimbursementViewMode,` to the `.select({...})`, add `reimbursementViewMode: row.reimbursementViewMode,` to the returned object, add `type ReimbursementViewMode` to the re-export block.

- [ ] **Step 5: Generate + apply migration**

Run: `pnpm db:generate` (creates the enum + column; no RLS needed — `user_settings` already has it).
Run: `pnpm db:push`
Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/db/schema/_enums.ts src/db/schema/user-settings.ts src/features/settings/ drizzle/
git commit -m "feat(settings): add reimbursement_view_mode (net/gross), default net"
```

---

## Phase 3 — Caminho de escrita (server)

### Task 6: Helpers drizzle de leitura/escrita das alocações

**Files:**

- Create: `src/features/transactions/allocation-writes.ts`

**Interfaces:**

- Consumes: `AllocationItem` (Task 3), `reimbursementAllocations` (Task 4).
- Produces (all `import "server-only"`):
  - `loadExpenseSplitsByIds(tx, userId, expenseIds): Promise<Record<string, CategoryAmount[]>>`
  - `replaceAllocationsForReimbursement(tx, userId, reimbursementId, allocations: AllocationItem[]): Promise<void>`
  - `loadAllocationsForTransactions(tx, userId, txIds): Promise<AllocationRow[]>` where `AllocationRow = { reimbursementTransactionId; expenseTransactionId; categoryId; amountCents }`

- [ ] **Step 1: Write the module**

```ts
// src/features/transactions/allocation-writes.ts
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { db } from "@/db";
import { reimbursementAllocations, transactionCategorySplits } from "@/db/schema";
import type { CategoryAmount } from "./reimbursements";
import type { AllocationItem } from "./schemas";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type AllocationRow = {
  reimbursementTransactionId: string;
  expenseTransactionId: string;
  categoryId: string | null;
  amountCents: number;
};

export async function loadExpenseSplitsByIds(
  tx: Tx,
  userId: string,
  expenseIds: string[],
): Promise<Record<string, CategoryAmount[]>> {
  if (expenseIds.length === 0) return {};
  const rows = await tx
    .select({
      transactionId: transactionCategorySplits.transactionId,
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, userId),
        inArray(transactionCategorySplits.transactionId, expenseIds),
      ),
    );
  const out: Record<string, CategoryAmount[]> = {};
  for (const r of rows) {
    (out[r.transactionId] ??= []).push({ categoryId: r.categoryId, amountCents: r.amountCents });
  }
  return out;
}

export async function replaceAllocationsForReimbursement(
  tx: Tx,
  userId: string,
  reimbursementId: string,
  allocations: AllocationItem[],
): Promise<void> {
  await tx
    .delete(reimbursementAllocations)
    .where(
      and(
        eq(reimbursementAllocations.userId, userId),
        eq(reimbursementAllocations.reimbursementTransactionId, reimbursementId),
      ),
    );
  const rows = allocations
    .filter((a) => a.amountCents > 0)
    .map((a) => ({
      userId,
      reimbursementTransactionId: reimbursementId,
      expenseTransactionId: a.expenseTransactionId,
      categoryId: a.categoryId,
      amountCents: a.amountCents,
    }));
  if (rows.length > 0) await tx.insert(reimbursementAllocations).values(rows);
}

export async function loadAllocationsForTransactions(
  tx: Tx,
  userId: string,
  txIds: string[],
): Promise<AllocationRow[]> {
  if (txIds.length === 0) return [];
  const rows = await tx
    .select({
      reimbursementTransactionId: reimbursementAllocations.reimbursementTransactionId,
      expenseTransactionId: reimbursementAllocations.expenseTransactionId,
      categoryId: reimbursementAllocations.categoryId,
      amountCents: reimbursementAllocations.amountCents,
    })
    .from(reimbursementAllocations)
    .where(and(eq(reimbursementAllocations.userId, userId)));
  return rows.filter(
    (r) => txIds.includes(r.reimbursementTransactionId) || txIds.includes(r.expenseTransactionId),
  );
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/allocation-writes.ts
git commit -m "feat(transactions): add allocation read/write drizzle helpers"
```

---

### Task 7: Server action `saveReimbursementAllocationsAction`

**Files:**

- Modify: `src/features/transactions/actions.ts`

**Interfaces:**

- Consumes: `reimbursementAllocationsInputSchema` (Task 3), `validateAllocations` (Task 2), helpers (Task 6), existing auth/`ActionResult` pattern in `actions.ts`.
- Produces: `async function saveReimbursementAllocationsAction(input): Promise<ActionResult<void>>` (server action).

**Note:** Read the top of `src/features/transactions/actions.ts` first to copy the exact auth helper, `ActionResult` shape, `db.transaction` usage, and `revalidatePath` calls already used by the other actions. Mirror them.

- [ ] **Step 1: Implement the action**

```ts
// add to src/features/transactions/actions.ts (mirror existing imports/patterns)
import { reimbursementAllocationsInputSchema } from "./schemas";
import { validateAllocations } from "./reimbursements";
import { loadExpenseSplitsByIds, replaceAllocationsForReimbursement } from "./allocation-writes";
import { transactions } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";

export async function saveReimbursementAllocationsAction(
  raw: unknown,
): Promise<ActionResult<void>> {
  const user = await requireUser(); // use the exact auth helper already in this file
  const parsed = reimbursementAllocationsInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const { reimbursementTransactionId, allocations } = parsed.data;

  return db
    .transaction(async (tx) => {
      // Verify types & ownership (invariants 3 & 4).
      const ids = [reimbursementTransactionId, ...allocations.map((a) => a.expenseTransactionId)];
      const txRows = await tx
        .select({
          id: transactions.id,
          type: transactions.type,
          amountCents: transactions.amountCents,
        })
        .from(transactions)
        .where(and(eq(transactions.userId, user.id), inArray(transactions.id, ids)));
      const byId = new Map(txRows.map((t) => [t.id, t]));

      const reimb = byId.get(reimbursementTransactionId);
      if (!reimb || reimb.type !== "income") {
        return { ok: false, error: "O reembolso precisa ser uma entrada (receita) sua." };
      }
      for (const a of allocations) {
        const exp = byId.get(a.expenseTransactionId);
        if (!exp || exp.type !== "expense") {
          return { ok: false, error: "Só é possível vincular a despesas suas." };
        }
      }

      const expenseSplitsById = await loadExpenseSplitsByIds(
        tx,
        user.id,
        allocations.map((a) => a.expenseTransactionId),
      );
      const check = validateAllocations({
        reimbursementAmountCents: reimb.amountCents,
        allocations,
        expenseSplitsById,
      });
      if (!check.ok) return { ok: false, error: check.error };

      await replaceAllocationsForReimbursement(
        tx,
        user.id,
        reimbursementTransactionId,
        allocations,
      );
      return { ok: true, data: undefined };
    })
    .then((r) => {
      if (r.ok) revalidatePath("/extrato"); // plus any other paths the existing actions revalidate
      return r;
    });
}
```

- [ ] **Step 2: Typecheck & lint**

Run: `pnpm typecheck && pnpm lint`
Expected: no errors. Fix import names to match the real helpers in `actions.ts` (`requireUser`, `ActionResult`, `revalidatePath` targets).

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/actions.ts
git commit -m "feat(transactions): saveReimbursementAllocationsAction with invariant checks"
```

---

### Task 8: Proteger updates existentes contra violação de invariante

**Files:**

- Modify: `src/features/transactions/actions.ts` (update de transação)

**Context:** Reduzir o valor de um reembolso abaixo do já alocado (invariante 1), ou reduzir/trocar/remover a categoria de uma despesa abaixo do já alocado (invariante 2), deixaria alocações inconsistentes. A action de update deve recusar.

- [ ] **Step 1: Add a guard in the update transaction action**

Within the existing `updateTransactionAction` (inside its `db.transaction`), after computing the new splits/amount and before writing, add:

```ts
// Guard reimbursement invariants on edit.
const existingAllocs = await tx
  .select({
    reimbursementTransactionId: reimbursementAllocations.reimbursementTransactionId,
    categoryId: reimbursementAllocations.categoryId,
    amountCents: reimbursementAllocations.amountCents,
  })
  .from(reimbursementAllocations)
  .where(
    and(
      eq(reimbursementAllocations.userId, user.id),
      or(
        eq(reimbursementAllocations.reimbursementTransactionId, id),
        eq(reimbursementAllocations.expenseTransactionId, id),
      ),
    ),
  );

if (existingAllocs.length > 0) {
  // As a reimbursement: new amount must still cover its allocations.
  const asReimbTotal = existingAllocs
    .filter((a) => a.reimbursementTransactionId === id)
    .reduce((s, a) => s + a.amountCents, 0);
  if (newAmountCents !== undefined && newAmountCents < asReimbTotal) {
    return {
      ok: false,
      error:
        "Esse valor é menor do que o já reembolsado em despesas vinculadas. Ajuste os vínculos primeiro.",
    };
  }
  // As an expense: each category's new split must still cover allocations to it.
  const key = (c: string | null) => c ?? "__null__";
  const newByCat = new Map<string, number>();
  for (const s of newSplits) newByCat.set(key(s.categoryId), s.amountCents);
  const allocByCat = new Map<string, number>();
  for (const a of existingAllocs.filter((a) => a.reimbursementTransactionId !== id)) {
    allocByCat.set(key(a.categoryId), (allocByCat.get(key(a.categoryId)) ?? 0) + a.amountCents);
  }
  for (const [cat, allocated] of allocByCat) {
    if ((newByCat.get(cat) ?? 0) < allocated) {
      return {
        ok: false,
        error:
          "A alteração deixaria uma categoria com gasto menor do que o já reembolsado. Ajuste os reembolsos primeiro.",
      };
    }
  }
}
```

Add `or` to the drizzle imports and `reimbursementAllocations` to the schema import. Use the real variable names for the computed new amount/splits in that action (read the function first; `newAmountCents`/`newSplits` are placeholders for whatever it already computes).

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/actions.ts
git commit -m "feat(transactions): guard reimbursement invariants on transaction edit"
```

---

## Phase 4 — Integração de leitura (visão líquida)

> Padrão geral: cada query SQL que soma `transaction_category_splits` ganha uma subquery correlacionada que subtrai `reimbursement_allocations` quando `settings.reimbursementViewMode === 'net'`. Cada feature já chama `getUserSettings(userId)` ou recebe o modo por parâmetro — passar `reimbursementViewMode` adiante igual a `creditCardReportMode`.

### Task 9: `list-queries.ts` — carregar alocações e líquido por transação

**Files:**

- Modify: `src/features/transactions/list-queries.ts`
- Modify: `src/features/transactions/types.ts` (se `TransactionListItem`/`CategoryRef` vivem lá)

**Interfaces:**

- Consumes: `applyReimbursements`, `sumAllocations` (Task 1); `getUserSettings` (Task 5).
- Produces: `TransactionListItem` ganha `reimbursedCents: number` (total abatido quando é despesa) e `reimbursementCount: number` (qtde de despesas vinculadas quando é reembolso). Em `gross`, ambos `0`.

- [ ] **Step 1: Fetch allocations for the page and attach derived fields**

After the existing split fetch block (`catByTx`), add a second query keyed by both sides:

```ts
const settings = await getUserSettings(userId);
const netMode = settings.reimbursementViewMode === "net";

const reimbursedByExpense = new Map<string, number>(); // expense tx -> total abated
const linkedExpensesByReimb = new Map<string, Set<string>>(); // reimb tx -> set(expense ids)
if (txIds.length > 0) {
  const allocRows = await db.execute(sql`
    SELECT reimbursement_transaction_id, expense_transaction_id, amount_cents
    FROM reimbursement_allocations
    WHERE user_id = ${userId}
      AND (reimbursement_transaction_id IN (${sql.join(
        txIds.map((id) => sql`${id}`),
        sql`, `,
      )})
        OR expense_transaction_id IN (${sql.join(
          txIds.map((id) => sql`${id}`),
          sql`, `,
        )}))
  `);
  for (const r of allocRows) {
    const exp = r.expense_transaction_id as string;
    const reimb = r.reimbursement_transaction_id as string;
    reimbursedByExpense.set(exp, (reimbursedByExpense.get(exp) ?? 0) + Number(r.amount_cents));
    (
      linkedExpensesByReimb.get(reimb) ?? linkedExpensesByReimb.set(reimb, new Set()).get(reimb)!
    ).add(exp);
  }
}
```

When building each item, set:

```ts
reimbursedCents: netMode ? (reimbursedByExpense.get(r.id) ?? 0) : 0,
reimbursementCount: netMode ? (linkedExpensesByReimb.get(r.id)?.size ?? 0) : 0,
```

Add both fields to `TransactionListItem`.

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/list-queries.ts src/features/transactions/types.ts
git commit -m "feat(transactions): list carries reimbursed/net per transaction"
```

---

### Task 10: `reports/queries.ts` — breakdown líquido por categoria

**Files:**

- Modify: `src/features/reports/queries.ts`

- [ ] **Step 1: Subtract allocations in loadCategoryRowsByType**

`loadCategoryRowsByType` precisa receber o modo. Onde `loadReportData` o chama, ler `settings.reimbursementViewMode` (já há `getUserSettings` no fluxo de reports) e passar adiante. No SQL, trocar `SUM(s.amount_cents)` pela expressão líquida quando `net`:

```ts
const allocDeduction =
  mode === "net"
    ? sql`- COALESCE((
      SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
      WHERE ra.expense_transaction_id = s.transaction_id
        AND ra.category_id IS NOT DISTINCT FROM s.category_id
    ), 0)`
    : sql``;
```

e usar `SUM(s.amount_cents ${allocDeduction})::bigint AS total_cents`. (Aplica só quando `type = 'expense'`; para `income` não há alocações por categoria — mas a receita do reembolso some via Task 13/totais, não aqui.)

- [ ] **Step 2: Typecheck + run reports tests if any**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/reports/queries.ts
git commit -m "feat(reports): category breakdown nets reimbursements in net mode"
```

---

### Task 11: `budgets/queries.ts` + `notifications/queries.ts` — gasto líquido

**Files:**

- Modify: `src/features/budgets/queries.ts`
- Modify: `src/features/notifications/queries.ts`

- [ ] **Step 1: Subtract allocations inside the spent/forecast subqueries**

Em cada subquery correlacionada de `spent_cents`/`forecast_cents`, trocar `SUM(s.amount_cents)` por:

```sql
SUM(s.amount_cents) - COALESCE((
  SELECT SUM(ra.amount_cents) FROM reimbursement_allocations ra
  WHERE ra.expense_transaction_id = s.transaction_id
    AND ra.category_id IS NOT DISTINCT FROM s.category_id
), 0)
```

quando `reimbursementViewMode === 'net'` (passar o modo como `loadBudgetsOverview`/`loadBudgetAlerts` já recebem `creditCardReportMode`; ler de `getUserSettings` no caller). `notifications` herda a mesma fórmula.

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/budgets/queries.ts src/features/notifications/queries.ts
git commit -m "feat(budgets,notifications): spent nets reimbursements in net mode"
```

---

### Task 12: `dashboard/queries.ts` — top categorias + receitas líquidas

**Files:**

- Modify: `src/features/dashboard/queries.ts`

- [ ] **Step 1: Net top categories + reduce income by allocations**

No bloco de top categorias (`GROUP BY c.id`), aplicar a mesma subtração da Task 10. No bloco de receitas do mês, quando `net`, subtrair `Σ alocações do período` do total de receita (alocações = parte de entradas que vira abatimento, então sai de receita). Passar `reimbursementViewMode` ao `loadDashboard` (lido de `getUserSettings` no caller, igual a `creditCardReportMode`).

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/dashboard/queries.ts
git commit -m "feat(dashboard): top categories and income net of reimbursements"
```

---

### Task 13: `statement-data.ts` — totais do extrato líquidos

**Files:**

- Modify: `src/features/transactions/statement-data.ts`

**Context:** `computeTotals` soma direto de `transactions` (não usa splits). Em `net`, subtrair `Σ alocações do período` **de receita e de despesa** (ambas caem o mesmo valor → líquido receita−despesa preservado = caixa real). Os valores das linhas individuais do extrato NÃO mudam (Task 9 só adiciona o badge).

- [ ] **Step 1: Subtract period allocations from both totals**

Em `computeTotals`, quando `reimbursementViewMode === 'net'`, calcular `Σ alocações` cujas transações (despesa OU reembolso) caem na janela/`mode` corrente e subtrair de `incomeCents` e `expenseCents`. Ler o modo via `getUserSettings`.

```sql
SELECT COALESCE(SUM(ra.amount_cents), 0)::bigint AS total
FROM reimbursement_allocations ra
JOIN transactions t ON t.id = ra.expense_transaction_id
WHERE ra.user_id = ${userId}
  AND ${bucket} BETWEEN ${from}::date AND ${to}::date
```

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/statement-data.ts
git commit -m "feat(transactions): statement totals net of reimbursements"
```

---

### Task 14: `reports/actions.ts` — drill-down com líquido por transação

**Files:**

- Modify: `src/features/reports/actions.ts`

- [ ] **Step 1: Annotate drill-down rows with abated amount**

Em `loadCategoryReportTransactionsAction`, quando `net`, juntar (LEFT JOIN/subquery) `reimbursement_allocations` casando `expense_transaction_id = transactions.id AND category_id IS NOT DISTINCT FROM s.category_id` e devolver `abatedCents` por linha (e o líquido = `s.amount_cents - abatedCents`). Expor no tipo `CategoryReportTransaction`.

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/features/reports/actions.ts
git commit -m "feat(reports): drill-down shows net per transaction"
```

---

## Phase 5 — UI

### Task 15: `ReimbursementEditor` + integração no drawer

**Files:**

- Modify: `src/features/transactions/transaction-drawer.tsx`

**Context:** Espelhar o componente `SplitEditor` (mesma pasta/arquivo, ~linhas 843–921) e a seção de categoria (~494–537). A seção "Reembolsos" só aparece para `type !== "transfer"` e quando a transação já existe (precisa de ids para vincular). Comportamento adaptativo:

- `type === "expense"`: lista "Reembolsado por" — cada linha escolhe uma entrada (income) + categoria (entre as categorias da despesa) + valor; rodapé "líquido R$X".
- `type === "income"`: lista "Reembolsa as despesas" — cada linha escolhe uma despesa + categoria + valor; rodapé "alocado R$X de R$Y · sobra R$Z (receita)".

**Note:** Reusar o seletor de transação a partir da busca do extrato (`searchTransactions`/filtros). Salvar via `saveReimbursementAllocationsAction` (sempre normalizando para o formato `{ reimbursementTransactionId, allocations: [{ expenseTransactionId, categoryId, amountCents }] }` — mesmo quando a entrada é pela despesa, o `reimbursementTransactionId` é a entrada escolhida na linha).

- [ ] **Step 1: Build ReimbursementEditor (state + rows + add/remove + footer)** mirroring `SplitEditor`.
- [ ] **Step 2: Wire a "Reembolsos" section into the drawer** after the category section, gated by `type !== "transfer"` and existing transaction id.
- [ ] **Step 3: Call `saveReimbursementAllocationsAction` on save**, surfacing `error` via the existing toast (`sonner`) pattern used by other drawer actions.
- [ ] **Step 4: Typecheck + lint + manual smoke**

Run: `pnpm typecheck && pnpm lint`
Then `pnpm dev`, open an expense and an income, link both directions, confirm persistence and rejection messages.

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions/transaction-drawer.tsx
git commit -m "feat(transactions): reimbursement linking UI in drawer (both sides)"
```

---

### Task 16: Badge no `transaction-row.tsx`

**Files:**

- Modify: `src/features/transactions/transaction-row.tsx`

**Context:** A função `describeMeta` (~196–219) monta a linha de metadados. Usar `reimbursedCents`/`reimbursementCount` (Task 9).

- [ ] **Step 1: Extend describeMeta**

Para despesa com `reimbursedCents > 0`: incluir `↩ reembolsado ${formatMoney(reimbursedCents)} · líquido ${formatMoney(amountCents - reimbursedCents)}`. Para reembolso com `reimbursementCount > 0`: incluir `↩ reembolso · ${reimbursementCount} despesa(s)`. Reusar o formatador de moeda já usado no arquivo.

- [ ] **Step 2: Typecheck + visual check**

Run: `pnpm typecheck`
Then check the list in `pnpm dev`.

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/transaction-row.tsx
git commit -m "feat(transactions): reimbursement badge in transaction row"
```

---

### Task 17: Toggle nas Configurações

**Files:**

- Modify: a página/form de configurações (`src/app/(app)/configuracoes/...` e o form de settings que grava `statementViewMode`)
- Modify: a server action que persiste user settings (mesma que grava `statementViewMode`)

**Context:** Adicionar um seletor para `reimbursementViewMode` usando `REIMBURSEMENT_VIEW_MODE_LABELS` (Task 5), no mesmo padrão visual do seletor de `statementViewMode`/`creditCardReportMode`.

- [ ] **Step 1: Add the control + persist the field** (estender o zod/action de settings para aceitar `reimbursementViewMode`).
- [ ] **Step 2: Typecheck + lint + manual check**

Run: `pnpm typecheck && pnpm lint`
Then toggle in `pnpm dev` and confirm reports/dashboard switch between net/gross.

- [ ] **Step 3: Commit**

```bash
git add src/app/\(app\)/configuracoes src/features/settings
git commit -m "feat(settings): UI toggle for reimbursement view mode"
```

---

## Phase 6 — Verificação end-to-end

### Task 18: Smoke E2E + verificação manual

- [ ] **Step 1: Manual end-to-end (net mode default)**
  1. Criar despesa R$300 dividida Alimentação R$240 + Bebidas R$60.
  2. Criar entrada R$225 e, pela entrada, alocar R$200/Alimentação + R$25/Bebidas à despesa.
  3. Conferir: extrato mostra linhas reais (300/225) + badges; relatório mostra Alimentação R$40, Bebidas R$35; orçamento desconta; dashboard receita não inclui R$225; total líquido do mês = −75.
  4. Alternar para `gross` em Configurações → tudo volta ao bruto.
  5. Tentar reduzir a entrada para R$100 → recusa com mensagem; tentar zerar Bebidas na despesa → recusa.

- [ ] **Step 2: (Opcional) Playwright** em `e2e/` cobrindo o fluxo do drawer pelos dois lados, se o custo se justificar (seguir os padrões de `e2e/`).

- [ ] **Step 3: Full check**

Run: `pnpm test && pnpm typecheck && pnpm lint`
Expected: all green.

- [ ] **Step 4: Commit (if e2e added)**

```bash
git add e2e/
git commit -m "test(e2e): reimbursement linking flow"
```

---

## Self-Review (cobertura do spec)

- Modelo de dados → Task 4. ✅
- Toggle `reimbursement_view_mode` + leitura → Task 5; UI → Task 17. ✅
- Helper central `applyReimbursements` → Task 1; invariantes → Task 2; zod → Task 3. ✅
- Escrita/validação (server) → Tasks 6–8 (invariantes 1–4 cobertas). ✅
- Integração de leitura: reports (Task 10, 14), budgets/notifications (Task 11), dashboard (Task 12), list/badge (Task 9, 16), statement totals (Task 13). ✅
- UI drawer dois lados → Task 15. ✅
- Casos de borda (editar abaixo do alocado, cascade, categoria null `IS NOT DISTINCT FROM`) → Tasks 8, 4, 10/11. ✅
- Parcelamento/duplicação não copiam alocações → comportamento default (nada a fazer); confirmar em revisão de `actions.ts` que as funções de installment/duplicate não tocam `reimbursement_allocations`. ✅
- Testes → Tasks 1–3 (unit) + Task 18 (e2e/manual). ✅
