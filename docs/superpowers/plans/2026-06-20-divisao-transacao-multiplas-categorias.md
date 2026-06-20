# Divisão de Transação em Múltiplas Categorias — Plano de Implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir que uma transação (receita/despesa) divida seu valor total entre N categorias, com todas as agregações por categoria (relatórios, drill-down, dashboard, orçamentos, alertas, extrato) refletindo as fatias.

**Architecture:** Nova tabela de junção `transaction_category_splits` como fonte única da verdade para "valor por categoria". Toda transação não-transferência tem 1+ splits cujo `SUM(amount_cents) = transactions.amount_cents`. A coluna `transactions.category_id` é mantida nesta entrega (Fase 1) com **escrita dupla** apenas como rede de segurança — nenhuma leitura a usa mais. A remoção da coluna é uma Fase 2 (follow-up, após verificação em produção).

**Tech Stack:** Next.js 15 (App Router, Server Actions), Drizzle ORM, Postgres/Supabase (RLS), Zod, React (useState), Tailwind, dinero.js, Vitest, Playwright.

## Global Constraints

- Valores sempre em **centavos** (`bigint mode:"number"`). Nunca floats.
- Invariante: para `type <> 'transfer'`, `SUM(splits.amount_cents) = transactions.amount_cents`.
- `transaction_category_splits.amount_cents` tem CHECK `> 0` — **nunca** inserir split de valor 0.
- Transferências **não** têm splits.
- Recorrências permanecem **categoria única** nesta entrega (geram 1 split por lançamento).
- Multi-tenant: toda query filtra por `user_id`; toda tabela tem RLS `user_id = (SELECT auth.uid())` e `DEFAULT auth.uid()` em `user_id`.
- Padrão de agregação por categoria (decorar mentalmente): trocar
  `LEFT JOIN categories c ON c.id = transactions.category_id` + `SUM(transactions.amount_cents)`
  por `JOIN transaction_category_splits s ON s.transaction_id = transactions.id` +
  `LEFT JOIN categories c ON c.id = s.category_id` + `SUM(s.amount_cents)`.
- Queries de **totais não-por-categoria** (resumo, evolução, cashflow, saldo) **continuam** lendo `transactions.amount_cents` SEM juntar splits (evita fan-out).
- Sufixo de comando: testes com `pnpm test`, tipos com `pnpm typecheck`, build com `pnpm build`.
- Commits: mensagem termina com `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`. Trabalhar em branch (não na `main`).

---

## File Structure

**Criar:**

- `src/db/schema/transaction-category-splits.ts` — schema Drizzle da tabela de junção.
- `drizzle/00XX_transaction_category_splits.sql` — migração custom: RLS, default, backfill (após `db:generate`).
- `src/features/transactions/split-amounts.ts` — helpers puros de distribuição de centavos.
- `src/features/transactions/split-amounts.test.ts` — testes unitários dos helpers.
- `src/features/transactions/category-splits.ts` — helpers de leitura/escrita de splits (carregar splits por transactionId, inserir splits).

**Modificar:**

- `src/db/schema/index.ts` — exportar o novo schema.
- `src/features/transactions/schemas.ts` — `categories[]` no lugar de `categoryId`.
- `src/features/transactions/actions.ts` — create/update/installments/duplicate/loadForEdit escrevem splits + dual-write.
- `src/features/categories/actions.ts` — merge somando fatias; delete checa splits.
- `src/features/reports/queries.ts` — breakdown por categoria via splits.
- `src/features/reports/actions.ts` — drill-down via splits (valor parcial).
- `src/features/dashboard/queries.ts` — top categorias via splits.
- `src/features/budgets/queries.ts` — gasto por categoria via splits.
- `src/features/notifications/queries.ts` — alertas de orçamento via splits.
- `src/features/transactions/list-queries.ts` — `categories[]` por transação + filtro via EXISTS.
- `src/features/transactions/types.ts` — tipo `TransactionSplitInput`.
- `src/features/transactions/transaction-row.tsx` — badge "N categorias".
- `src/features/transactions/transaction-drawer.tsx` — UI de divisão.

---

## Task 1: Helpers de distribuição de centavos (puro, TDD)

**Files:**

- Create: `src/features/transactions/split-amounts.ts`
- Test: `src/features/transactions/split-amounts.test.ts`

**Interfaces:**

- Produces:
  - `type SplitInput = { categoryId: string | null; amountCents: number }`
  - `splitEvenly(totalCents: number, parts: number): number[]` — divide em `parts` inteiros somando exato ao total; resto distribuído nas primeiras parcelas (idêntico à lógica atual de `createInstallments`).
  - `buildInstallmentSplits(categories: SplitInput[], installmentTotal: number): { amountCents: number; splits: SplitInput[] }[]` — uma entrada por parcela; `amountCents` = soma das fatias da parcela; `splits` só inclui fatias `> 0`.

- [ ] **Step 1: Write the failing test**

```ts
// src/features/transactions/split-amounts.test.ts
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
    expect(nonZero[0]).toEqual({ categoryId: "a", amountCents: 1 });
    expect(result[0].amountCents).toBe(1);
    expect(result[1].amountCents).toBe(0);
  });

  it("single installment returns the categories unchanged", () => {
    const cats = [
      { categoryId: "a", amountCents: 700 },
      { categoryId: null, amountCents: 300 },
    ];
    const result = buildInstallmentSplits(cats, 1);
    expect(result).toHaveLength(1);
    expect(result[0].amountCents).toBe(1000);
    expect(result[0].splits).toEqual(cats);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- split-amounts`
Expected: FAIL (module/exports não existem).

- [ ] **Step 3: Write minimal implementation**

```ts
// src/features/transactions/split-amounts.ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- split-amounts`
Expected: PASS (todos os casos).

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions/split-amounts.ts src/features/transactions/split-amounts.test.ts
git commit -m "feat(transactions): add cent-exact split distribution helpers"
```

---

## Task 2: Schema + migração da tabela de junção (com backfill e RLS)

**Files:**

- Create: `src/db/schema/transaction-category-splits.ts`
- Modify: `src/db/schema/index.ts`
- Create: `drizzle/00XX_transaction_category_splits.sql` (número = próximo disponível)

**Interfaces:**

- Produces: `transactionCategorySplits` (Drizzle table) com colunas `id, userId, transactionId, categoryId, amountCents, createdAt, updatedAt`.

- [ ] **Step 1: Criar o schema Drizzle**

```ts
// src/db/schema/transaction-category-splits.ts
import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, unique, uuid } from "drizzle-orm/pg-core";
import { categories } from "./categories";
import { transactions } from "./transactions";
import { tenantColumns } from "./_shared";

export const transactionCategorySplits = pgTable(
  "transaction_category_splits",
  {
    ...tenantColumns,
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => categories.id, {
      onDelete: "set null",
    }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  },
  (t) => [
    check("chk_tcs_amount_positive", sql`${t.amountCents} > 0`),
    unique("uq_tcs_transaction_category").on(t.transactionId, t.categoryId),
    index("idx_tcs_transaction").on(t.transactionId),
    index("idx_tcs_category").on(t.categoryId),
  ],
);
```

- [ ] **Step 2: Exportar no barrel**

Modify `src/db/schema/index.ts` — adicionar logo após a linha `export * from "./transactions";`:

```ts
export * from "./transaction-category-splits";
```

- [ ] **Step 3: Gerar a migração da tabela**

Run: `pnpm db:generate`
Expected: cria um arquivo `drizzle/00XX_*.sql` com `CREATE TABLE transaction_category_splits ...` (constraints + índices). Anote o número `00XX`.

- [ ] **Step 4: Anexar RLS, default e backfill à migração gerada**

Editar o arquivo gerado no Step 3 e adicionar ao final (segue o padrão de `drizzle/0002_rls_policies.sql` e `0003_user_id_defaults.sql`):

```sql
--> statement-breakpoint
-- RLS + tenant default (mirror of transactions)
ALTER TABLE transaction_category_splits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON transaction_category_splits TO authenticated;
--> statement-breakpoint
CREATE POLICY "transaction_category_splits_owner_all" ON transaction_category_splits
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE transaction_category_splits ALTER COLUMN user_id SET DEFAULT auth.uid();
--> statement-breakpoint
-- Backfill: 1 split per existing non-transfer transaction (carries full amount,
-- including category_id NULL for "sem categoria").
INSERT INTO transaction_category_splits (user_id, transaction_id, category_id, amount_cents)
SELECT user_id, id, category_id, amount_cents
FROM transactions
WHERE type <> 'transfer';
```

- [ ] **Step 5: Aplicar a migração**

Run: `pnpm db:migrate`
Expected: aplica sem erro. (Se o projeto usa `db:push`, rodar `pnpm db:push` para a tabela e aplicar o bloco RLS/backfill via SQL diretamente no Supabase — usar o MCP postgres/Supabase para executar o SQL do Step 4.)

> ⚠️ Antes de rodar o backfill em produção, tirar um snapshot do banco no Supabase.

- [ ] **Step 6: Verificar a invariante pós-backfill**

Rodar no banco (via MCP postgres):

```sql
SELECT COUNT(*) AS violacoes
FROM transactions t
LEFT JOIN (
  SELECT transaction_id, SUM(amount_cents) AS s
  FROM transaction_category_splits GROUP BY transaction_id
) g ON g.transaction_id = t.id
WHERE t.type <> 'transfer' AND COALESCE(g.s, 0) <> t.amount_cents;
```

Expected: `violacoes = 0`.

- [ ] **Step 7: Commit**

```bash
git add src/db/schema/transaction-category-splits.ts src/db/schema/index.ts drizzle/
git commit -m "feat(db): add transaction_category_splits table with RLS and backfill"
```

---

## Task 3: Helpers de escrita/leitura de splits

**Files:**

- Create: `src/features/transactions/category-splits.ts`

**Interfaces:**

- Consumes: `SplitInput` (Task 1), `transactionCategorySplits` (Task 2), `db` transaction handle.
- Produces:
  - `async function insertSplits(tx, userId, transactionId, splits: SplitInput[]): Promise<void>` — insere os splits (`> 0`) para uma transação.
  - `async function replaceSplits(tx, userId, transactionId, splits: SplitInput[]): Promise<void>` — apaga splits existentes e reinsere.
  - `function primaryCategoryId(splits: SplitInput[]): string | null` — para o dual-write: `categoryId` da única split, ou `null` se 0/2+.
  - `async function loadSplitsByTransactionIds(userId, ids: string[]): Promise<Map<string, {categoryId: string|null; amountCents: number}[]>>` — para listagem.

- [ ] **Step 1: Implementar os helpers**

```ts
// src/features/transactions/category-splits.ts
import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { transactionCategorySplits } from "@/db/schema";
import type { SplitInput } from "./split-amounts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function insertSplits(
  tx: Tx,
  userId: string,
  transactionId: string,
  splits: SplitInput[],
): Promise<void> {
  const rows = splits
    .filter((s) => s.amountCents > 0)
    .map((s) => ({
      userId,
      transactionId,
      categoryId: s.categoryId,
      amountCents: s.amountCents,
    }));
  if (rows.length > 0) await tx.insert(transactionCategorySplits).values(rows);
}

export async function replaceSplits(
  tx: Tx,
  userId: string,
  transactionId: string,
  splits: SplitInput[],
): Promise<void> {
  await tx
    .delete(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, userId),
        eq(transactionCategorySplits.transactionId, transactionId),
      ),
    );
  await insertSplits(tx, userId, transactionId, splits);
}

// Dual-write helper (Fase 1): mirror category_id on the transaction row.
export function primaryCategoryId(splits: SplitInput[]): string | null {
  return splits.length === 1 ? splits[0]!.categoryId : null;
}

export async function loadSplitsByTransactionIds(
  userId: string,
  ids: string[],
): Promise<Map<string, { categoryId: string | null; amountCents: number }[]>> {
  const out = new Map<string, { categoryId: string | null; amountCents: number }[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      transactionId: transactionCategorySplits.transactionId,
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, userId),
        inArray(transactionCategorySplits.transactionId, ids),
      ),
    );
  for (const r of rows) {
    const list = out.get(r.transactionId) ?? [];
    list.push({ categoryId: r.categoryId, amountCents: Number(r.amountCents) });
    out.set(r.transactionId, list);
  }
  return out;
}
```

- [ ] **Step 2: Verificar tipos**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/features/transactions/category-splits.ts
git commit -m "feat(transactions): add split read/write helpers"
```

---

## Task 4: Zod schemas — `categories[]` no lugar de `categoryId`

**Files:**

- Modify: `src/features/transactions/schemas.ts`
- Test: `src/features/transactions/schemas.test.ts` (criar)

**Interfaces:**

- Produces: `categories: { categoryId: string|null; amountCents: number }[]` em `createIncomeOrExpenseSchema` e `updateTransactionSchema`; tipos `CreateIncomeOrExpenseInput`, `UpdateTransactionInput` atualizados.

- [ ] **Step 1: Write the failing test**

```ts
// src/features/transactions/schemas.test.ts
import { describe, expect, it } from "vitest";
import { createIncomeOrExpenseSchema } from "./schemas";

const base = {
  type: "expense" as const,
  accountId: "11111111-1111-1111-1111-111111111111",
  description: "Compra",
  amountCents: 1000,
  date: "2026-06-20",
  tags: [],
};

describe("createIncomeOrExpenseSchema categories", () => {
  it("accepts a single category covering the total", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [{ categoryId: null, amountCents: 1000 }],
    });
    expect(r.success).toBe(true);
  });
  it("accepts a split that sums to the total", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 600 },
        { categoryId: "33333333-3333-3333-3333-333333333333", amountCents: 400 },
      ],
    });
    expect(r.success).toBe(true);
  });
  it("rejects when the split sum != total", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 600 },
        { categoryId: "33333333-3333-3333-3333-333333333333", amountCents: 300 },
      ],
    });
    expect(r.success).toBe(false);
  });
  it("rejects duplicate categories", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 500 },
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 500 },
      ],
    });
    expect(r.success).toBe(false);
  });
  it("rejects null category when splitting (2+ rows)", () => {
    const r = createIncomeOrExpenseSchema.safeParse({
      ...base,
      categories: [
        { categoryId: null, amountCents: 500 },
        { categoryId: "22222222-2222-2222-2222-222222222222", amountCents: 500 },
      ],
    });
    expect(r.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- schemas`
Expected: FAIL (campo `categories` não existe; ainda usa `categoryId`).

- [ ] **Step 3: Aplicar a mudança no schema**

Em `src/features/transactions/schemas.ts`:

Adicionar antes de `createIncomeOrExpenseSchema`:

```ts
const splitItem = z.object({
  categoryId: z.string().uuid().nullable(),
  amountCents: z.number().int().positive(),
});

function validateCategories(d: { amountCents: number; categories: z.infer<typeof splitItem>[] }) {
  const sum = d.categories.reduce((s, c) => s + c.amountCents, 0);
  if (sum !== d.amountCents) return false;
  const ids = d.categories.map((c) => c.categoryId);
  if (new Set(ids).size !== ids.length) return false; // sem duplicados (inclui 2x null)
  if (d.categories.length > 1 && ids.some((id) => id === null)) return false; // split exige categoria
  return true;
}
```

Em `createIncomeOrExpenseSchema`: remover a linha `categoryId: z.string().uuid().nullable().optional(),` e adicionar dentro do `.object({...})`:

```ts
    categories: z.array(splitItem).min(1, "Informe ao menos uma categoria"),
```

Depois dos `.refine` existentes, adicionar:

```ts
  .refine(validateCategories, {
    message: "A soma das categorias precisa ser igual ao valor total, sem repetir categoria",
    path: ["categories"],
  });
```

Em `updateTransactionSchema`: remover `categoryId: z.string().uuid().nullable().optional(),` e adicionar:

```ts
  categories: z.array(splitItem).min(1).optional(),
```

(Validação de soma no update é feita na action, que conhece o `amountCents` final.)

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- schemas`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions/schemas.ts src/features/transactions/schemas.test.ts
git commit -m "feat(transactions): replace single categoryId with categories[] in zod schemas"
```

---

## Task 5: Actions de transação escrevem splits (+ dual-write)

**Files:**

- Modify: `src/features/transactions/actions.ts`

**Interfaces:**

- Consumes: `insertSplits`, `replaceSplits`, `primaryCategoryId` (Task 3); `buildInstallmentSplits`, `SplitInput` (Task 1); `categories[]` (Task 4).
- Produces: `TransactionForEdit.categories: { categoryId: string|null; amountCents: number }[]` (substitui `categoryId`).

- [ ] **Step 1: Imports**

No topo de `actions.ts`, adicionar:

```ts
import { transactionCategorySplits } from "@/db/schema";
import { buildInstallmentSplits, type SplitInput } from "./split-amounts";
import { insertSplits, replaceSplits, primaryCategoryId } from "./category-splits";
```

(Incluir `transactionCategorySplits` na import existente de `@/db/schema` em vez de duplicar.)

- [ ] **Step 2: `createTransactionAction` (caso income/expense não parcelado)**

Substituir a desestruturação `const { ..., categoryId, ... } = parsed.data;` por `categories` no lugar de `categoryId`. O bloco de inserção single (linhas ~141-167) vira uma transação de banco que insere a transação e seus splits:

```ts
const {
  type,
  accountId,
  creditCardId,
  categories,
  invoiceId,
  amountCents,
  description,
  date,
  isPaid,
  notes,
  tags,
  installmentTotal,
} = parsed.data;

if (installmentTotal && installmentTotal > 1 && creditCardId) {
  const firstId = await createInstallments(uid, {
    creditCardId,
    invoiceId: invoiceId ?? null,
    categories,
    description,
    amountCents,
    date,
    notes: notes || null,
    tags: tags ?? [],
    installmentTotal,
  });
  if (!firstId) return { ok: false, error: "Falha ao criar parcelamento" };
  revalidate();
  return { ok: true, data: { id: firstId } };
}

const newId = await db.transaction(async (tx) => {
  const [row] = await tx
    .insert(transactions)
    .values({
      userId: uid,
      type,
      description,
      amountCents,
      date,
      purchaseDate: date,
      accountId: accountId ?? null,
      creditCardId: creditCardId ?? null,
      categoryId: primaryCategoryId(categories), // dual-write (Fase 1)
      invoiceId: invoiceId ?? null,
      isPaid: creditCardId ? true : isPaid,
      paidAt: (creditCardId ? true : isPaid) ? date : null,
      notes: notes || null,
      tags: tags ?? [],
    })
    .returning({ id: transactions.id });
  if (!row) throw new Error("Falha ao criar transação");
  await insertSplits(tx, uid, row.id, categories);
  return row.id;
});

revalidate();
return { ok: true, data: { id: newId } };
```

- [ ] **Step 3: `createInstallments` aceita `categories` e grava splits por parcela**

Trocar a assinatura do param `categoryId: string | null` por `categories: SplitInput[]`. Calcular as fatias por parcela com `buildInstallmentSplits` e gravar splits dentro da `db.transaction` já existente. Substituir o cálculo `base/remainder/amounts` por:

```ts
const { installmentTotal, amountCents, categories } = params;
const perInstallment = buildInstallmentSplits(categories, installmentTotal);
const amounts = perInstallment.map((p) => p.amountCents);
```

Na inserção da primeira parcela e das demais, trocar `categoryId: params.categoryId` por `categoryId: primaryCategoryId(perInstallment[i].splits)` (use índice 0 para a primeira) e, logo após cada `.insert(...).returning(...)` / `.insert(...)`, gravar os splits da parcela. Para a primeira:

```ts
      .returning({ id: transactions.id });
    if (!first) return null;
    await insertSplits(tx, userId, first.id, perInstallment[0]!.splits);
```

Para as demais (dentro do `for`), capturar o id e inserir splits:

```ts
for (let i = 1; i < installmentTotal; i++) {
  const [parcel] = await tx
    .insert(transactions)
    .values({
      userId,
      type: "expense",
      description: `${params.description} (${i + 1}/${installmentTotal})`,
      amountCents: amounts[i]!,
      date: installmentDates[i]!,
      purchaseDate: firstDate,
      creditCardId: params.creditCardId,
      invoiceId: explicitInvoiceIds[i],
      categoryId: primaryCategoryId(perInstallment[i]!.splits),
      isPaid: true,
      installmentOfId: first.id,
      installmentNumber: i + 1,
      installmentTotal,
      tags: params.tags,
    })
    .returning({ id: transactions.id });
  if (parcel) await insertSplits(tx, userId, parcel.id, perInstallment[i]!.splits);
}
```

- [ ] **Step 4: `updateTransactionAction` faz replace dos splits**

Após o bloco que monta `updates` e antes/depois dos `db.update`, envolver tudo numa `db.transaction`. Remover `if (parsed.data.categoryId !== undefined) updates.categoryId = ...`. Para transações **não-transferência**, quando `parsed.data.categories !== undefined`:

```ts
await db.transaction(async (tx) => {
  // ... os db.update existentes, trocando db.update por tx.update ...

  if (existing.type !== "transfer" && parsed.data.categories !== undefined) {
    const cats = parsed.data.categories;
    const finalAmount = parsed.data.amountCents ?? Number(/* existing amount */);
    const sum = cats.reduce((s, c) => s + c.amountCents, 0);
    if (sum !== finalAmount) throw new Error("Soma das categorias difere do valor total");
    await replaceSplits(tx, uid, id, cats);
    await tx
      .update(transactions)
      .set({ categoryId: primaryCategoryId(cats), updatedAt: new Date() })
      .where(and(eq(transactions.id, id), eq(transactions.userId, uid)));
  }
});
```

Carregar `existing.amountCents` no SELECT inicial (`amountCents: transactions.amountCents`) para o fallback. Converter o `throw` em `return { ok: false, error: ... }` capturando com try/catch ao redor da transação.

- [ ] **Step 5: `loadTransactionForEditAction` retorna `categories[]`**

Após carregar `row`, buscar os splits e montar `categories`:

```ts
const splitRows = await db
  .select({
    categoryId: transactionCategorySplits.categoryId,
    amountCents: transactionCategorySplits.amountCents,
  })
  .from(transactionCategorySplits)
  .where(
    and(eq(transactionCategorySplits.userId, uid), eq(transactionCategorySplits.transactionId, id)),
  );
const categories = splitRows.map((s) => ({
  categoryId: s.categoryId,
  amountCents: Number(s.amountCents),
}));
```

No retorno, trocar `categoryId: row.categoryId` por `categories` (se vazio — caso transferência — `categories: []`). Atualizar o tipo `TransactionForEdit`: remover `categoryId: string | null;` e adicionar `categories: { categoryId: string | null; amountCents: number }[];`. Remover a seleção de `categoryId` do SELECT (não é mais usada).

- [ ] **Step 6: `duplicateTransactionAction` copia splits**

Envolver a cópia numa `db.transaction`; após criar `copy`, carregar os splits do original e inseri-los na cópia:

```ts
const newId = await db.transaction(async (tx) => {
  const [copy] = await tx
    .insert(transactions)
    .values({
      userId: uid,
      type: original.type,
      description: `${original.description} (cópia)`,
      amountCents: original.amountCents,
      date: today,
      purchaseDate: today,
      accountId: original.accountId,
      categoryId: original.categoryId,
      isPaid: false,
      tags: original.tags ?? [],
      notes: original.notes,
    })
    .returning({ id: transactions.id });
  if (!copy) throw new Error("Falha ao duplicar transação");
  const orig = await tx
    .select({
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, uid),
        eq(transactionCategorySplits.transactionId, original.id),
      ),
    );
  await insertSplits(
    tx,
    uid,
    copy.id,
    orig.map((s) => ({ categoryId: s.categoryId, amountCents: Number(s.amountCents) })),
  );
  return copy.id;
});
```

- [ ] **Step 7: Verificar tipos e build**

Run: `pnpm typecheck && pnpm test`
Expected: PASS (testes de Task 1/4 continuam verdes; tipos ok).

- [ ] **Step 8: Commit**

```bash
git add src/features/transactions/actions.ts
git commit -m "feat(transactions): write category splits on create/update/installments/duplicate"
```

---

## Task 6: Merge de categorias somando fatias + delete checa splits

**Files:**

- Modify: `src/features/categories/actions.ts`

**Interfaces:**

- Consumes: `transactionCategorySplits` (Task 2).

- [ ] **Step 1: Imports**

Adicionar `transactionCategorySplits` à import de `@/db/schema` e `sql` (já importado).

- [ ] **Step 2: `deleteCategoryAction` — checar splits, não `categoryId`**

Substituir a contagem (linhas ~162-167) por contagem na tabela de splits:

```ts
const [{ count }] = (await db
  .select({ count: sql<number>`COUNT(*)::int` })
  .from(transactionCategorySplits)
  .where(
    and(eq(transactionCategorySplits.userId, uid), eq(transactionCategorySplits.categoryId, id)),
  )) as [{ count: number }];
```

- [ ] **Step 3: `mergeCategoryAction` — somar fatias ao reapontar**

Substituir o `tx.update(transactions).set({ categoryId: target })...` (linhas ~226-229) por lógica de merge nos splits. Dentro do `db.transaction`:

```ts
// 1) Para transações que já têm split no destino E na origem: somar no destino.
await tx.execute(sql`
      UPDATE transaction_category_splits dst
      SET amount_cents = dst.amount_cents + src.amount_cents, updated_at = now()
      FROM transaction_category_splits src
      WHERE src.user_id = ${uid}
        AND dst.user_id = ${uid}
        AND src.category_id = ${parsed.data.sourceId}
        AND dst.category_id = ${parsed.data.targetId}
        AND src.transaction_id = dst.transaction_id
    `);
// 2) Apagar os splits de origem que foram somados (já existia destino).
await tx.execute(sql`
      DELETE FROM transaction_category_splits src
      WHERE src.user_id = ${uid}
        AND src.category_id = ${parsed.data.sourceId}
        AND EXISTS (
          SELECT 1 FROM transaction_category_splits dst
          WHERE dst.user_id = ${uid}
            AND dst.category_id = ${parsed.data.targetId}
            AND dst.transaction_id = src.transaction_id
        )
    `);
// 3) Os splits de origem restantes (sem destino na mesma transação): reapontar.
await tx.execute(sql`
      UPDATE transaction_category_splits
      SET category_id = ${parsed.data.targetId}, updated_at = now()
      WHERE user_id = ${uid} AND category_id = ${parsed.data.sourceId}
    `);
// 4) Dual-write (Fase 1): manter transactions.category_id coerente.
await tx.execute(sql`
      UPDATE transactions SET category_id = ${parsed.data.targetId}, updated_at = now()
      WHERE user_id = ${uid} AND category_id = ${parsed.data.sourceId}
    `);
```

Manter o reparent de subcategorias e o delete da categoria de origem (linhas ~231-239) como estão.

- [ ] **Step 4: Verificar tipos**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/categories/actions.ts
git commit -m "feat(categories): merge category splits summing overlaps; delete checks splits"
```

---

## Task 7: Relatórios — breakdown por categoria via splits

**Files:**

- Modify: `src/features/reports/queries.ts`

**Interfaces:** nenhuma mudança de tipo pública (`CategoryRow`, `CategoryGroupRow` permanecem).

- [ ] **Step 1: Reescrever `loadCategoryRowsByType`**

Substituir o `db.execute(sql\`...\`)`(linhas ~218-241) por (junta splits; soma`s.amount_cents`; categorias vêm de `s.category_id`):

```ts
const rows = await db.execute(sql`
    SELECT
      c.id AS category_id,
      c.parent_id AS parent_id,
      c.name AS name,
      c.color AS color,
      c.icon AS icon,
      p.name AS parent_name,
      p.color AS parent_color,
      p.icon AS parent_icon,
      SUM(s.amount_cents)::bigint AS total_cents,
      COUNT(*)::int AS count
    FROM transactions
    JOIN transaction_category_splits s ON s.transaction_id = transactions.id
    LEFT JOIN categories c ON c.id = s.category_id
    LEFT JOIN categories p ON p.id = c.parent_id
    LEFT JOIN credit_card_invoices ON credit_card_invoices.id = transactions.invoice_id
    WHERE transactions.user_id = ${userId}
      AND transactions.is_paid = true
      AND transactions.type = ${type}
      AND ${NOT_INVOICE_PAYMENT_SQL}
      AND ${bucket} BETWEEN ${from}::date AND ${to}::date
    GROUP BY c.id, c.parent_id, c.name, c.color, c.icon, p.name, p.color, p.icon
    ORDER BY SUM(s.amount_cents) DESC
  `);
```

(O `.map` que segue não muda — `category_id` NULL continua virando "Sem categoria".)

> Resumo/evolução (linhas ~99-116 e ~145-164) **não mudam** — eles não quebram por categoria.

- [ ] **Step 2: Verificar tipos e build**

Run: `pnpm typecheck && pnpm build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/features/reports/queries.ts
git commit -m "feat(reports): aggregate category breakdown from splits"
```

---

## Task 8: Drill-down de relatório — valor parcial via splits

**Files:**

- Modify: `src/features/reports/actions.ts`

- [ ] **Step 1: Reescrever a query e o `categoryClause`**

Trocar `categoryClause` (linhas ~50-53) e a query (linhas ~55-76) para juntar splits e exibir `s.amount_cents`:

```ts
const categoryClause =
  input.categoryId === null ? sql`s.category_id IS NULL` : sql`s.category_id = ${input.categoryId}`;

const rows = await db.execute(sql`
    SELECT
      transactions.id,
      transactions.description,
      s.amount_cents AS amount_cents,
      transactions.type,
      transactions.date,
      transactions.installment_number,
      transactions.installment_total,
      accounts.name AS account_name,
      credit_cards.name AS card_name
    FROM transactions
    JOIN transaction_category_splits s ON s.transaction_id = transactions.id
    LEFT JOIN accounts ON accounts.id = transactions.account_id
    LEFT JOIN credit_cards ON credit_cards.id = transactions.credit_card_id
    LEFT JOIN credit_card_invoices ON credit_card_invoices.id = transactions.invoice_id
    WHERE transactions.user_id = ${user.id}
      AND transactions.is_paid = true
      AND transactions.type = ${input.type}
      AND ${categoryClause}
      AND ${bucket} BETWEEN ${input.from}::date AND ${input.to}::date
    ORDER BY transactions.date DESC, transactions.created_at DESC
  `);
```

(O `.map` lê `amount_cents` — agora é o valor parcial da categoria. Sem outras mudanças.)

- [ ] **Step 2: Verificar tipos**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/features/reports/actions.ts
git commit -m "feat(reports): drill-down shows per-category split amount"
```

---

## Task 9: Dashboard — top categorias via splits

**Files:**

- Modify: `src/features/dashboard/queries.ts`

- [ ] **Step 1: Reescrever a query `categoryRows`**

Substituir (linhas ~176-198) o select de top categorias por uma versão com splits. Como `bucketDateExpr` referencia `transactions.*`, manter Drizzle query builder mas trocar o join/sum:

```ts
const categoryRows = await db
  .select({
    categoryId: categories.id,
    name: categories.name,
    color: categories.color,
    total: sql<number>`SUM(${transactionCategorySplits.amountCents})::bigint`,
  })
  .from(transactions)
  .innerJoin(
    transactionCategorySplits,
    eq(transactionCategorySplits.transactionId, transactions.id),
  )
  .leftJoin(categories, eq(transactionCategorySplits.categoryId, categories.id))
  .leftJoin(creditCardInvoices, eq(transactions.invoiceId, creditCardInvoices.id))
  .where(
    and(
      eq(transactions.userId, userId),
      eq(transactions.type, "expense"),
      eq(transactions.isPaid, true),
      notInvoicePayment(),
      gte(categoryBucket, sql`${currentMonthStart}::date`),
      lte(categoryBucket, sql`${currentMonthEnd}::date`),
    ),
  )
  .groupBy(categories.id)
  .orderBy(sql`SUM(${transactionCategorySplits.amountCents}) DESC`)
  .limit(8);
```

Adicionar `transactionCategorySplits` à import de `@/db/schema` no topo.

> `upcoming` (linhas ~200-222) mostra a categoria "principal" de transações **não pagas** (previsão). Mantê-la lendo `transactions.category_id` (dual-write garante coerência) — não precisa de splits. Saldo/cashflow/month totals **não mudam**.

- [ ] **Step 2: Verificar tipos e build**

Run: `pnpm typecheck && pnpm build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/features/dashboard/queries.ts
git commit -m "feat(dashboard): top categories from splits"
```

---

## Task 10: Orçamentos — gasto por categoria via splits

**Files:**

- Modify: `src/features/budgets/queries.ts`

- [ ] **Step 1: Reescrever os dois subselects de `spent`/`forecast`**

Em `loadBudgetsOverview` (linhas ~76-97), nos dois `SELECT SUM(t.amount_cents) ...`, juntar splits e somar `s.amount_cents`, mantendo o match hierárquico:

```ts
      COALESCE((
        SELECT SUM(s.amount_cents)
        FROM transactions t
        JOIN transaction_category_splits s ON s.transaction_id = t.id
        LEFT JOIN categories tc ON tc.id = s.category_id
        LEFT JOIN credit_card_invoices ci ON ci.id = t.invoice_id
        WHERE t.user_id = ${userId}
          AND t.type = 'expense'
          AND t.is_paid = true
          AND (tc.id = b.category_id OR tc.parent_id = b.category_id)
          AND ${bucketSQL} BETWEEN ${monthStart}::date AND ${monthEnd}::date
      ), 0)::bigint AS spent_cents,
```

E o de `forecast` igual, trocando `t.is_paid = false`. O agrupamento/totais em JS não mudam.

- [ ] **Step 2: Verificar tipos e build**

Run: `pnpm typecheck && pnpm build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/features/budgets/queries.ts
git commit -m "feat(budgets): compute spent/forecast per category from splits"
```

---

## Task 11: Alertas de orçamento — via splits

**Files:**

- Modify: `src/features/notifications/queries.ts`

- [ ] **Step 1: Reescrever o subselect `spent` em `loadBudgetAlerts`**

Em `loadBudgetAlerts` (linhas ~168-178), aplicar o mesmo transform da Task 10:

```ts
      COALESCE((
        SELECT SUM(s.amount_cents)
        FROM transactions t
        JOIN transaction_category_splits s ON s.transaction_id = t.id
        LEFT JOIN categories tc ON tc.id = s.category_id
        LEFT JOIN credit_card_invoices ci ON ci.id = t.invoice_id
        WHERE t.user_id = ${userId}
          AND t.type = 'expense'
          AND t.is_paid = true
          AND (tc.id = b.category_id OR tc.parent_id = b.category_id)
          AND ${bucketSQL} BETWEEN ${monthStart}::date AND ${monthEnd}::date
      ), 0)::bigint AS spent_cents
```

> `billNotifications` (linhas ~64-86) mostra a categoria de contas a pagar (não pagas) — mantém `transactions.category_id` (dual-write). Sem mudança.

- [ ] **Step 2: Verificar tipos**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/features/notifications/queries.ts
git commit -m "feat(notifications): budget alerts compute spent from splits"
```

---

## Task 12: Listagem do extrato — `categories[]` por transação + filtro

**Files:**

- Modify: `src/features/transactions/list-queries.ts`

**Interfaces:**

- Produces: `TransactionListItem.categories: CategoryRef[]` (substitui `category`), onde
  `type CategoryRef = { id: string | null; name: string; color: string|null; icon: string|null; parentName: string|null; parentColor: string|null; parentIcon: string|null; amountCents: number }`.
  Manter também `category: CategoryRef | null` como a fatia principal/maior (compatibilidade com `transaction-row` antes da Task 13). **Após a Task 13** o componente passa a usar `categories`.

- [ ] **Step 1: Atualizar o tipo `TransactionListItem`**

Adicionar `CategoryRef` e o campo `categories`:

```ts
export type CategoryRef = {
  id: string | null;
  name: string;
  color: string | null;
  icon: string | null;
  parentName: string | null;
  parentColor: string | null;
  parentIcon: string | null;
  amountCents: number;
};
```

No tipo `TransactionListItem`, **substituir** o campo `category` antigo por `CategoryRef | null` (a fatia principal/maior, para compatibilidade com `transaction-row`) e adicionar `categories`:

```ts
  category: CategoryRef | null; // fatia principal (maior); null = sem categoria
  categories: CategoryRef[];
```

`CategoryRef` cobre todos os campos que `transaction-row` lê hoje (`name`, `color`, `icon`, `parentName`, `parentColor`, `parentIcon`), então o componente continua compilando.

- [ ] **Step 2: Filtro por categoria via EXISTS (sem fan-out na contagem)**

Adicionar imports: `transactionCategorySplits` em `@/db/schema`. Substituir o bloco do filtro (linhas ~90-91):

```ts
if (filters.categoryIds && filters.categoryIds.length > 0) {
  clauses.push(sql`EXISTS (
      SELECT 1 FROM transaction_category_splits tcs
      WHERE tcs.transaction_id = ${transactions.id}
        AND tcs.category_id IN (${sql.join(
          filters.categoryIds.map((id) => sql`${id}`),
          sql`, `,
        )})
    )`);
}
```

Remover a leftJoin a `categories`/`parent` da query principal **não** é necessário; mas como agora os splits trazem as categorias, simplificar: remover do `select` os campos `categoryId/categoryName/...parentCategoryIcon` e os `leftJoin(categories...)`/`leftJoin(parent...)` da query principal (a categoria vem do Step 3). Manter o `alias`/imports só se ainda usados em `getTransactionById`.

- [ ] **Step 3: Carregar splits + categorias para a página e montar `categories[]`**

Após obter `rows` e antes de montar `items`, buscar splits + dados de categoria das transações da página com um `db.execute` (junta categories e parent):

```ts
const txIds = rows.map((r) => r.id);
const catByTx = new Map<string, CategoryRef[]>();
if (txIds.length > 0) {
  const splitRows = await db.execute(sql`
      SELECT s.transaction_id, s.amount_cents,
             c.id AS category_id, c.name AS name, c.color AS color, c.icon AS icon,
             p.name AS parent_name, p.color AS parent_color, p.icon AS parent_icon
      FROM transaction_category_splits s
      LEFT JOIN categories c ON c.id = s.category_id
      LEFT JOIN categories p ON p.id = c.parent_id
      WHERE s.user_id = ${userId}
        AND s.transaction_id IN (${sql.join(
          txIds.map((id) => sql`${id}`),
          sql`, `,
        )})
      ORDER BY s.amount_cents DESC
    `);
  for (const r of splitRows) {
    const tid = r.transaction_id as string;
    const list = catByTx.get(tid) ?? [];
    list.push({
      id: (r.category_id as string | null) ?? null,
      name: (r.name as string | null) ?? "Sem categoria",
      color: (r.color as string | null) ?? null,
      icon: (r.icon as string | null) ?? null,
      parentName: (r.parent_name as string | null) ?? null,
      parentColor: (r.parent_color as string | null) ?? null,
      parentIcon: (r.parent_icon as string | null) ?? null,
      amountCents: Number(r.amount_cents),
    });
    catByTx.set(tid, list);
  }
}
```

No `rows.map<TransactionListItem>(...)`, trocar a montagem de `category` por:

```ts
    categories: catByTx.get(r.id) ?? [],
    category: (catByTx.get(r.id) ?? [])[0] ?? null, // fatia principal (maior), compat
```

Remover as referências a `r.categoryId/r.categoryName/...` que não existem mais no select.

- [ ] **Step 4: `getTransactionById` (mesmo tratamento)**

Aplicar o mesmo: remover os joins de categoria do select, carregar splits da transação e montar `categories`/`category`. (Reusar `loadSplitsByTransactionIds` da Task 3 para um único id, juntando os nomes via uma query a `categories`, OU replicar o `db.execute` acima com `s.transaction_id = ${id}`.)

- [ ] **Step 5: Verificar tipos e build**

Run: `pnpm typecheck && pnpm build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/features/transactions/list-queries.ts
git commit -m "feat(transactions): list carries per-transaction category splits; filter via EXISTS"
```

---

## Task 13: Frontend — linha do extrato (badge) e drawer (divisão)

**Files:**

- Modify: `src/features/transactions/transaction-row.tsx`
- Modify: `src/features/transactions/transaction-drawer.tsx`

- [ ] **Step 1: Badge "N categorias" na linha**

Em `transaction-row.tsx`, `CategoryGlyph` usa `t.category` (fatia principal) — mantém. Em `describeMeta` (linhas ~206-212), quando houver 2+ categorias, mostrar badge no lugar do nome único:

```ts
if (t.categories.length > 1) {
  return source
    ? `${t.categories.length} categorias · ${source}`
    : `${t.categories.length} categorias`;
}
const cat = t.category
  ? t.category.parentName
    ? `${t.category.parentName} › ${t.category.name}`
    : t.category.name
  : "Sem categoria";
return source ? `${cat} · ${source}` : cat;
```

- [ ] **Step 2: Estado de divisão no drawer**

Em `transaction-drawer.tsx`, substituir `const [categoryId, setCategoryId] = useState<string | null>(null);` por:

```ts
type SplitRow = { categoryId: string | null; amountCents: number };
const [categoryId, setCategoryId] = useState<string | null>(null); // modo simples
const [splitMode, setSplitMode] = useState(false);
const [splits, setSplits] = useState<SplitRow[]>([]);
```

No reset (`!editingId` e `resetFormKeepingTarget`): `setCategoryId(null); setSplitMode(false); setSplits([]);`.

No load de edição (após `setAmountCents`), usar `t.categories`:

```ts
if (t.categories.length > 1) {
  setSplitMode(true);
  setSplits(t.categories.map((c) => ({ categoryId: c.categoryId, amountCents: c.amountCents })));
  setCategoryId(null);
} else {
  setSplitMode(false);
  setCategoryId(t.categories[0]?.categoryId ?? null);
  setSplits([]);
}
```

(`loadTransactionForEditAction` agora retorna `categories` — Task 5.)

- [ ] **Step 3: UI de divisão**

Substituir o bloco do campo categoria (linhas ~451-464) por: select único quando `!splitMode`, lista quando `splitMode`, com botão de alternância, indicador de restante e "jogar restante na última linha". Usar `format` de `@/lib/money` para o restante.

```tsx
{
  type !== "transfer" && (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label htmlFor="category">Categoria</Label>
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground text-xs underline"
          onClick={() => {
            if (!splitMode) {
              setSplits([
                { categoryId, amountCents },
                { categoryId: null, amountCents: 0 },
              ]);
              setSplitMode(true);
            } else {
              setSplitMode(false);
              setCategoryId(splits[0]?.categoryId ?? null);
            }
          }}
        >
          {splitMode ? "Categoria única" : "Dividir em categorias"}
        </button>
      </div>

      {!splitMode ? (
        <SearchableSelect
          id="category"
          value={categoryId ?? "none"}
          onValueChange={(v) => setCategoryId(v === "none" || v === null ? null : v)}
          items={categoryOptions}
          placeholder="Sem categoria"
          searchPlaceholder="Buscar categoria…"
          emptyMessage="Nenhuma categoria encontrada"
        />
      ) : (
        <SplitEditor
          splits={splits}
          setSplits={setSplits}
          totalCents={amountCents}
          categoryOptions={categoryOptions}
        />
      )}
    </div>
  );
}
```

Adicionar o componente `SplitEditor` no fim do arquivo:

```tsx
function SplitEditor({
  splits,
  setSplits,
  totalCents,
  categoryOptions,
}: {
  splits: { categoryId: string | null; amountCents: number }[];
  setSplits: (s: { categoryId: string | null; amountCents: number }[]) => void;
  totalCents: number;
  categoryOptions: SearchableSelectItem[];
}) {
  const assigned = splits.reduce((s, x) => s + x.amountCents, 0);
  const remaining = totalCents - assigned;
  const update = (i: number, patch: Partial<{ categoryId: string | null; amountCents: number }>) =>
    setSplits(splits.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  return (
    <div className="space-y-2">
      {splits.map((s, i) => (
        <div key={i} className="flex items-center gap-2">
          <div className="flex-1">
            <SearchableSelect
              value={s.categoryId ?? "none"}
              onValueChange={(v) =>
                update(i, { categoryId: v === "none" || v === null ? null : v })
              }
              items={categoryOptions}
              placeholder="Categoria"
              searchPlaceholder="Buscar categoria…"
              emptyMessage="Nenhuma categoria encontrada"
            />
          </div>
          <div className="w-32">
            <MoneyInput
              valueCents={s.amountCents}
              onChange={(v) => update(i, { amountCents: v })}
            />
          </div>
          {splits.length > 2 && (
            <button
              type="button"
              className="text-muted-foreground text-xs"
              aria-label="Remover"
              onClick={() => setSplits(splits.filter((_, idx) => idx !== i))}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between text-xs">
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground underline"
          onClick={() => setSplits([...splits, { categoryId: null, amountCents: 0 }])}
        >
          + Adicionar categoria
        </button>
        <span className={cn(remaining === 0 ? "text-income" : "text-expense")}>
          {remaining === 0 ? "Fechado" : `Restante: ${format(remaining)}`}
          {remaining !== 0 && splits.length > 0 && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() =>
                update(splits.length - 1, {
                  amountCents: splits[splits.length - 1]!.amountCents + remaining,
                })
              }
            >
              jogar na última
            </button>
          )}
        </span>
      </div>
    </div>
  );
}
```

Adicionar `import { format } from "@/lib/money";` no topo do drawer.

- [ ] **Step 4: Submit envia `categories`**

Em `handleSubmit`, montar `categories` a partir do modo e validar a soma antes de chamar a action:

```ts
const categories =
  type === "transfer"
    ? []
    : splitMode
      ? splits.filter((s) => s.amountCents > 0)
      : [{ categoryId, amountCents }];

if (type !== "transfer") {
  const sum = categories.reduce((s, c) => s + c.amountCents, 0);
  if (sum !== amountCents) {
    setError("A soma das categorias precisa ser igual ao valor total");
    return;
  }
  if (categories.length > 1 && categories.some((c) => c.categoryId === null)) {
    setError("Escolha uma categoria em cada linha da divisão");
    return;
  }
}
```

Trocar `categoryId,` por `categories,` nas três chamadas: `updateTransactionAction(...)`, `createTransactionAction({type, ...})` (income/expense) e remover `categoryId` de lá. Para a **recorrência** inline (`createRecurrenceAction`), manter `categoryId: splitMode ? null : categoryId` (recorrência é categoria única nesta entrega — se dividido, cria sem categoria no template; opcionalmente desabilitar "Repetir" quando `splitMode`).

> Nota: parcelamento + divisão é suportado pelo backend (Task 5). O preview de parcelas (`InstallmentPreview`) continua usando só o total — sem mudança.

- [ ] **Step 5: Verificar tipos e build**

Run: `pnpm typecheck && pnpm build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/features/transactions/transaction-row.tsx src/features/transactions/transaction-drawer.tsx
git commit -m "feat(transactions): split-by-category UI in drawer and N-categories badge in list"
```

---

## Task 14: Verificação end-to-end

**Files:** nenhum (verificação manual + invariante).

- [ ] **Step 1: Suite automatizada**

Run: `pnpm test && pnpm typecheck && pnpm build`
Expected: tudo PASS.

- [ ] **Step 2: Fluxos manuais (rodar `pnpm dev`)**

- [ ] Criar despesa R$ 200 dividida em 2 categorias (120/80) → salvar.
- [ ] Relatórios: cada categoria aparece com sua fatia; soma das fatias = 200.
- [ ] Drill-down da categoria: transação aparece com **valor parcial** (120 / 80), não 200.
- [ ] Dashboard "top categorias": fatias contam separadamente.
- [ ] Orçamento das categorias divididas: gasto reflete as fatias.
- [ ] Extrato: linha mostra badge "2 categorias"; abrir edição reabre no modo dividido com os valores.
- [ ] Editar para 3 categorias (somando o total) → salvar → reconferir relatório.
- [ ] Editar de volta para 1 categoria → badge some, drill-down mostra valor cheio.
- [ ] Parcelar (ex. 3x) uma compra dividida → conferir: cada parcela soma suas categorias; total por categoria exato.
- [ ] Mesclar duas categorias que aparecem juntas numa transação → a transação fica com 1 fatia somada na categoria destino (sem erro de unique).

- [ ] **Step 3: Invariante no banco (via MCP postgres)**

```sql
SELECT COUNT(*) AS violacoes
FROM transactions t
LEFT JOIN (SELECT transaction_id, SUM(amount_cents) s FROM transaction_category_splits GROUP BY transaction_id) g
  ON g.transaction_id = t.id
WHERE t.type <> 'transfer' AND COALESCE(g.s,0) <> t.amount_cents;
```

Expected: `0` (antes e depois dos fluxos acima).

- [ ] **Step 4: Commit final / abrir PR** (quando o usuário pedir).

---

## Fase 2 (follow-up — NÃO executar nesta entrega)

Após verificação em produção da Fase 1:

1. Remover a escrita dupla de `transactions.category_id` (Tasks 5 e 6 — linhas marcadas "dual-write").
2. Migração: `ALTER TABLE transactions DROP COLUMN category_id;` e remover `categoryId` do schema Drizzle + dos selects remanescentes (`upcoming` no dashboard e `billNotifications` passam a ler a fatia principal via splits).
3. Avaliar suporte a splits em recorrências (template com tabela de splits própria).
