// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  inserts: [] as { table: unknown; v: Record<string, unknown> | Record<string, unknown>[] }[],
  seq: 0,
  user: "11111111-1111-4111-8111-111111111111",
}));

vi.mock("@/db", () => {
  const makeTx = () => ({
    insert: (table: unknown) => ({
      values: (v: Record<string, unknown>) => {
        h.inserts.push({ table, v });
        const p = Promise.resolve(undefined) as Promise<undefined> & {
          returning: () => Promise<{ id: string }[]>;
        };
        p.returning = async () => [{ id: `row-${++h.seq}` }];
        return p;
      },
    }),
    update: () => ({ set: () => ({ where: async () => undefined }) }),
  });
  return { db: { transaction: async (fn: (tx: unknown) => unknown) => fn(makeTx()) } };
});
vi.mock("./category-splits", () => ({
  insertSplits: vi.fn(async () => undefined),
  replaceSplits: vi.fn(async () => undefined),
  primaryCategoryId: (s: { categoryId: string | null }[]) =>
    s.length === 1 ? s[0]!.categoryId : null,
}));
vi.mock("@/features/cards/invoice-ensure", () => ({ getOrCreateInvoiceId: vi.fn() }));
vi.mock("./allocation-writes", () => ({
  loadExpenseSplitsByIds: vi.fn(),
  replaceAllocationsForExpense: vi.fn(),
  replaceAllocationsForReimbursement: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: h.user } } }) },
  }),
}));

import { createInstallmentsForUser, createTransactionForUser } from "./core";
import { createTransactionAction } from "./actions";

const ACC = "22222222-2222-4222-8222-222222222222";
const ACC2 = "22222222-2222-4222-8222-222222222223";
const CARD = "33333333-3333-4333-8333-333333333333";
const CAT = "44444444-4444-4444-8444-444444444444";
const INV = "55555555-5555-4555-8555-555555555555";

const expense = (over = {}) => ({
  type: "expense" as const,
  accountId: ACC,
  categories: [{ categoryId: CAT, amountCents: 1000 }],
  amountCents: 1000,
  description: "Café",
  date: "2026-12-10",
  isPaid: true,
  tags: [],
  ...over,
});

const txRows = () =>
  h.inserts
    .filter((i) => !Array.isArray(i.v) && "amountCents" in i.v && "description" in i.v)
    .map((i) => i.v as Record<string, unknown>);

beforeEach(() => {
  h.inserts.length = 0;
  h.seq = 0;
});

describe("createTransactionForUser", () => {
  it("grava sourceExternalId e importId do parâmetro extra", async () => {
    const r = await createTransactionForUser(h.user, expense(), {
      sourceExternalId: "ext-1",
      importId: "imp-1",
    });
    expect(r).toMatchObject({ ok: true, data: { ids: ["row-1"] } });
    expect(txRows()[0]).toMatchObject({
      sourceExternalId: "ext-1",
      importId: "imp-1",
      userId: h.user,
    });
  });

  it("sem extra, as colunas de origem ficam nulas", async () => {
    await createTransactionForUser(h.user, expense());
    expect(txRows()[0]).toMatchObject({ sourceExternalId: null, importId: null });
  });

  it("a ação pública descarta sourceExternalId enviado pelo cliente", async () => {
    const sneaky = { ...expense(), sourceExternalId: "forjado", importId: "forjado" };
    const r = await createTransactionAction(sneaky as never);
    expect(r.ok).toBe(true);
    expect(txRows()[0]).toMatchObject({ sourceExternalId: null, importId: null });
  });

  it("transferência devolve os dois ids e cada lado leva a sua origem", async () => {
    const r = await createTransactionForUser(
      h.user,
      {
        type: "transfer",
        sourceAccountId: ACC,
        destinationAccountId: ACC2,
        amountCents: 5000,
        description: "Transf",
        date: "2026-12-10",
        tags: [],
      },
      { sourceExternalId: "lado-A", pairSourceExternalId: "lado-B", importId: "imp-1" },
    );
    expect(r).toMatchObject({ ok: true, data: { ids: ["row-1", "row-2"] } });
    const rows = txRows();
    expect(rows[0]).toMatchObject({ transferDirection: "out", sourceExternalId: "lado-A" });
    expect(rows[1]).toMatchObject({ transferDirection: "in", sourceExternalId: "lado-B" });
  });

  it("invoiceId explícito do extra vence o do input (e o trigger)", async () => {
    await createTransactionForUser(h.user, expense({ accountId: null, creditCardId: CARD }), {
      invoiceId: INV,
    });
    expect(txRows()[0]).toMatchObject({ invoiceId: INV, isPaid: true });
  });
});

describe("createInstallmentsForUser", () => {
  it("devolve N ids e só a primeira parcela recebe a origem bancária", async () => {
    const r = await createInstallmentsForUser(
      h.user,
      {
        creditCardId: CARD,
        invoiceId: null,
        categories: [{ categoryId: CAT, amountCents: 6000 }],
        description: "Tênis",
        amountCents: 6000,
        date: "2026-12-10",
        notes: null,
        tags: [],
        installmentTotal: 3,
      },
      { sourceExternalId: "ext-9", importId: "imp-9" },
    );
    expect(r.ids).toHaveLength(3);
    const rows = txRows();
    expect(rows.map((x) => x.sourceExternalId ?? null)).toEqual(["ext-9", null, null]);
    expect(rows.map((x) => x.importId ?? null)).toEqual(["imp-9", null, null]);
  });
});

describe("core.ts", () => {
  it("não importa next/cache nem requireUserId", () => {
    const src = readFileSync(join(process.cwd(), "src/features/transactions/core.ts"), "utf8");
    expect(src).not.toMatch(/from "next\/cache"/);
    expect(src).not.toMatch(/requireUserId\(/);
    expect(src).not.toMatch(/revalidatePath\(|revalidate\(\)/);
  });
});
