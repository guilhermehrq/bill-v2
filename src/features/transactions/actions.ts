"use server";

import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { reimbursementAllocations, transactions, transactionCategorySplits } from "@/db/schema";
import { createClient } from "@/lib/supabase/server";
import {
  reimbursementAllocationsInputSchema,
  expenseReimbursementsInputSchema,
  type CreateTransactionInput,
  type UpdateTransactionInput,
  type DeleteScope,
} from "./schemas";
import { insertSplits } from "./category-splits";
import { validateAllocations, validateExpenseReimbursements } from "./reimbursements";
import {
  loadExpenseSplitsByIds,
  replaceAllocationsForExpense,
  replaceAllocationsForReimbursement,
} from "./allocation-writes";

import {
  createTransactionForUser,
  deleteTransactionForUser,
  stripInstallmentSuffix,
  updateTransactionForUser,
  type ActionResult,
} from "./core";

async function requireUserId(): Promise<string | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Não autenticado" };
  return user.id;
}

function revalidate() {
  revalidatePath("/");
  revalidatePath("/extrato");
  revalidatePath("/contas");
  revalidatePath("/categorias");
  revalidatePath("/recorrencias");
}

export async function createTransactionAction(
  input: CreateTransactionInput,
): Promise<ActionResult<{ id: string }>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };
  const r = await createTransactionForUser(uid, input);
  if (!r.ok) return r;
  revalidate();
  return { ok: true, data: { id: r.data.id } };
}

export async function updateTransactionAction(
  id: string,
  input: UpdateTransactionInput,
): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };
  const r = await updateTransactionForUser(uid, id, input);
  if (r.ok) revalidate();
  return r;
}

export async function loadTransactionForEditAction(
  id: string,
): Promise<ActionResult<TransactionForEdit>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const [row] = await db
    .select({
      id: transactions.id,
      description: transactions.description,
      amountCents: transactions.amountCents,
      type: transactions.type,
      date: transactions.date,
      isPaid: transactions.isPaid,
      notes: transactions.notes,
      accountId: transactions.accountId,
      creditCardId: transactions.creditCardId,
      invoiceId: transactions.invoiceId,
      transferPairId: transactions.transferPairId,
      transferDirection: transactions.transferDirection,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
      recurrenceId: transactions.recurrenceId,
    })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .limit(1);

  if (!row) return { ok: false, error: "Transação não encontrada" };

  let mirrorAccountId: string | null = null;
  if (row.type === "transfer" && row.transferPairId) {
    const [mirror] = await db
      .select({ accountId: transactions.accountId })
      .from(transactions)
      .where(and(eq(transactions.id, row.transferPairId), eq(transactions.userId, uid)))
      .limit(1);
    mirrorAccountId = mirror?.accountId ?? null;
  }

  const splitRows = await db
    .select({
      categoryId: transactionCategorySplits.categoryId,
      amountCents: transactionCategorySplits.amountCents,
    })
    .from(transactionCategorySplits)
    .where(
      and(
        eq(transactionCategorySplits.userId, uid),
        eq(transactionCategorySplits.transactionId, id),
      ),
    );
  const categories = splitRows.map((s) => ({
    categoryId: s.categoryId,
    amountCents: Number(s.amountCents),
  }));

  const isInstallment = (row.installmentTotal ?? 0) > 1;
  const groupKind: "installment" | "recurring" | null = isInstallment
    ? "installment"
    : row.recurrenceId
      ? "recurring"
      : null;

  return {
    ok: true,
    data: {
      id: row.id,
      // Para parcelas a descrição é guardada com o sufixo "(n/total)"; mostramos a base.
      description: isInstallment ? stripInstallmentSuffix(row.description) : row.description,
      amountCents: Number(row.amountCents),
      type: row.type,
      date: row.date,
      isPaid: row.isPaid,
      notes: row.notes,
      accountId: row.accountId,
      creditCardId: row.creditCardId,
      invoiceId: row.invoiceId,
      categories,
      transferDirection: row.transferDirection,
      transferPairAccountId: mirrorAccountId,
      groupKind,
      installmentNumber: row.installmentNumber,
      installmentTotal: row.installmentTotal,
      recurrenceId: row.recurrenceId,
    },
  };
}

export type TransactionForEdit = {
  id: string;
  description: string;
  amountCents: number;
  type: "income" | "expense" | "transfer";
  date: string;
  isPaid: boolean;
  notes: string | null;
  accountId: string | null;
  creditCardId: string | null;
  invoiceId: string | null;
  categories: { categoryId: string | null; amountCents: number }[];
  transferDirection: "in" | "out" | null;
  transferPairAccountId: string | null;
  groupKind: "installment" | "recurring" | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  recurrenceId: string | null;
};

export async function togglePaidAction(id: string, isPaid: boolean): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const result = await db
    .update(transactions)
    .set({
      isPaid,
      paidAt: isPaid ? new Date().toISOString().slice(0, 10) : null,
      updatedAt: new Date(),
    })
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .returning({ id: transactions.id });

  if (result.length === 0) return { ok: false, error: "Transação não encontrada" };

  revalidate();
  return { ok: true, data: undefined };
}

export async function deleteTransactionAction(
  id: string,
  scope?: DeleteScope,
): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };
  const r = await deleteTransactionForUser(uid, id, scope);
  if (r.ok) revalidate();
  return r;
}

export async function duplicateTransactionAction(
  id: string,
): Promise<ActionResult<{ id: string }>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const [original] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .limit(1);

  if (!original) return { ok: false, error: "Transação não encontrada" };
  if (original.type === "transfer") {
    return { ok: false, error: "Duplicar transferência não é suportado no MVP" };
  }

  const today = new Date().toISOString().slice(0, 10);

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

  revalidate();
  return { ok: true, data: { id: newId } };
}

export async function saveReimbursementAllocationsAction(raw: unknown): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const parsed = reimbursementAllocationsInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const { reimbursementTransactionId, allocations } = parsed.data;

  try {
    const result = await db.transaction(async (tx) => {
      const ids = [reimbursementTransactionId, ...allocations.map((a) => a.expenseTransactionId)];
      const txRows = await tx
        .select({
          id: transactions.id,
          type: transactions.type,
          amountCents: transactions.amountCents,
        })
        .from(transactions)
        .where(and(eq(transactions.userId, uid), inArray(transactions.id, ids)));
      const byId = new Map(txRows.map((t) => [t.id, t]));

      const reimb = byId.get(reimbursementTransactionId);
      if (!reimb || reimb.type !== "income") {
        return { ok: false, error: "O reembolso precisa ser uma entrada (receita) sua." } as const;
      }
      for (const a of allocations) {
        const exp = byId.get(a.expenseTransactionId);
        if (!exp || exp.type !== "expense") {
          return { ok: false, error: "Só é possível vincular a despesas suas." } as const;
        }
      }

      const expenseSplitsById = await loadExpenseSplitsByIds(
        tx,
        uid,
        allocations.map((a) => a.expenseTransactionId),
      );
      const check = validateAllocations({
        reimbursementAmountCents: Number(reimb.amountCents),
        allocations,
        expenseSplitsById,
      });
      if (!check.ok) return { ok: false, error: check.error } as const;

      await replaceAllocationsForReimbursement(tx, uid, reimbursementTransactionId, allocations);
      return { ok: true } as const;
    });

    if (!result.ok) return { ok: false, error: result.error };
    revalidate();
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Falha ao salvar reembolso" };
  }
}

export type ReimbursementLink = {
  otherTransactionId: string;
  otherDescription: string;
  otherDate: string;
  otherAmountCents: number;
  categoryId: string | null;
  categoryName: string | null;
  amountCents: number;
};

function mapLinkRow(r: Record<string, unknown>): ReimbursementLink {
  return {
    otherTransactionId: r.other_id as string,
    otherDescription: (r.other_description as string | null) ?? "",
    otherDate: r.other_date as string,
    otherAmountCents: Number(r.other_amount),
    categoryId: (r.category_id as string | null) ?? null,
    categoryName: (r.category_name as string | null) ?? null,
    amountCents: Number(r.amount_cents),
  };
}

// Loads existing reimbursement links for a transaction, from its own perspective.
// For an expense: the reimbursements that cover it. For an income: the expenses it covers.
export type ReimbursementOwnCategory = { categoryId: string | null; categoryName: string | null };

export async function loadReimbursementLinksAction(transactionId: string): Promise<
  ActionResult<{
    side: "expense" | "income" | "other";
    links: ReimbursementLink[];
    ownCategories: ReimbursementOwnCategory[];
  }>
> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const [tx0] = await db
    .select({ id: transactions.id, type: transactions.type })
    .from(transactions)
    .where(and(eq(transactions.id, transactionId), eq(transactions.userId, uid)))
    .limit(1);
  if (!tx0) return { ok: false, error: "Transação não encontrada" };

  if (tx0.type === "expense") {
    const rows = await db.execute(sql`
      SELECT ra.amount_cents, ra.category_id, c.name AS category_name,
             other.id AS other_id, other.description AS other_description,
             other.date AS other_date, other.amount_cents AS other_amount
      FROM reimbursement_allocations ra
      JOIN transactions other ON other.id = ra.reimbursement_transaction_id
      LEFT JOIN categories c ON c.id = ra.category_id
      WHERE ra.user_id = ${uid} AND ra.expense_transaction_id = ${transactionId}
      ORDER BY other.date DESC
    `);
    const catRows = await db.execute(sql`
      SELECT s.category_id, c.name AS category_name
      FROM transaction_category_splits s
      LEFT JOIN categories c ON c.id = s.category_id
      WHERE s.user_id = ${uid} AND s.transaction_id = ${transactionId}
      ORDER BY s.amount_cents DESC
    `);
    const ownCategories = catRows.map((r) => ({
      categoryId: (r.category_id as string | null) ?? null,
      categoryName: (r.category_name as string | null) ?? null,
    }));
    return { ok: true, data: { side: "expense", links: rows.map(mapLinkRow), ownCategories } };
  }
  if (tx0.type === "income") {
    const rows = await db.execute(sql`
      SELECT ra.amount_cents, ra.category_id, c.name AS category_name,
             other.id AS other_id, other.description AS other_description,
             other.date AS other_date, other.amount_cents AS other_amount
      FROM reimbursement_allocations ra
      JOIN transactions other ON other.id = ra.expense_transaction_id
      LEFT JOIN categories c ON c.id = ra.category_id
      WHERE ra.user_id = ${uid} AND ra.reimbursement_transaction_id = ${transactionId}
      ORDER BY other.date DESC
    `);
    return { ok: true, data: { side: "income", links: rows.map(mapLinkRow), ownCategories: [] } };
  }
  return { ok: true, data: { side: "other", links: [], ownCategories: [] } };
}

export type ReimbursementCandidateCategory = {
  categoryId: string | null;
  categoryName: string | null;
  amountCents: number;
};
export type ReimbursementCandidate = {
  id: string;
  description: string;
  date: string;
  amountCents: number;
  categories: ReimbursementCandidateCategory[];
};

// Searches transactions to link as reimbursements. forType is the type of the
// candidates wanted (income candidates when editing an expense; expense candidates
// when editing a reimbursement). Expense candidates carry their category splits so
// the editor can choose which category to abate.
export async function searchReimbursementCandidatesAction(input: {
  forType: "income" | "expense";
  query?: string;
}): Promise<ActionResult<ReimbursementCandidate[]>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const forType = input.forType === "income" ? "income" : "expense";
  const q = (input.query ?? "").trim();
  const rows = await db.execute(sql`
    SELECT id, description, date, amount_cents
    FROM transactions
    WHERE user_id = ${uid} AND type = ${forType}
      ${q ? sql`AND description ILIKE ${`%${q}%`}` : sql``}
    ORDER BY date DESC
    LIMIT 50
  `);
  const ids = rows.map((r) => r.id as string);

  const catByTx = new Map<string, ReimbursementCandidateCategory[]>();
  if (forType === "expense" && ids.length > 0) {
    const splitRows = await db.execute(sql`
      SELECT s.transaction_id, s.category_id, s.amount_cents, c.name AS category_name
      FROM transaction_category_splits s
      LEFT JOIN categories c ON c.id = s.category_id
      WHERE s.user_id = ${uid}
        AND s.transaction_id IN (${sql.join(
          ids.map((i) => sql`${i}`),
          sql`, `,
        )})
    `);
    for (const r of splitRows) {
      const tid = r.transaction_id as string;
      const list = catByTx.get(tid) ?? [];
      list.push({
        categoryId: (r.category_id as string | null) ?? null,
        categoryName: (r.category_name as string | null) ?? null,
        amountCents: Number(r.amount_cents),
      });
      catByTx.set(tid, list);
    }
  }

  return {
    ok: true,
    data: rows.map((r) => ({
      id: r.id as string,
      description: (r.description as string | null) ?? "",
      date: r.date as string,
      amountCents: Number(r.amount_cents),
      categories: catByTx.get(r.id as string) ?? [],
    })),
  };
}

// Saves reimbursement links from the EXPENSE side. Replaces only this expense's
// allocations (never touching a reimbursement's links to other expenses) and
// enforces both invariants, accounting for each reimbursement's allocations to
// other expenses.
export async function saveExpenseReimbursementsAction(raw: unknown): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const parsed = expenseReimbursementsInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const { expenseTransactionId, links } = parsed.data;

  try {
    const result = await db.transaction(async (tx) => {
      const [expense] = await tx
        .select({ id: transactions.id, type: transactions.type })
        .from(transactions)
        .where(and(eq(transactions.id, expenseTransactionId), eq(transactions.userId, uid)))
        .limit(1);
      if (!expense || expense.type !== "expense") {
        return { ok: false, error: "Só é possível editar reembolsos de uma despesa sua." } as const;
      }

      const reimbIds = [...new Set(links.map((l) => l.reimbursementTransactionId))];
      const reimbRows =
        reimbIds.length > 0
          ? await tx
              .select({
                id: transactions.id,
                type: transactions.type,
                amountCents: transactions.amountCents,
              })
              .from(transactions)
              .where(and(eq(transactions.userId, uid), inArray(transactions.id, reimbIds)))
          : [];
      const reimbById = new Map(reimbRows.map((r) => [r.id, r]));
      for (const id of reimbIds) {
        const r = reimbById.get(id);
        if (!r || r.type !== "income") {
          return {
            ok: false,
            error: "Os reembolsos precisam ser entradas (receitas) suas.",
          } as const;
        }
      }
      const reimbursementAmountById: Record<string, number> = {};
      for (const r of reimbRows) reimbursementAmountById[r.id] = Number(r.amountCents);

      const splitsById = await loadExpenseSplitsByIds(tx, uid, [expenseTransactionId]);
      const expenseSplits = splitsById[expenseTransactionId] ?? [];

      const otherAllocatedByReimbursement: Record<string, number> = {};
      if (reimbIds.length > 0) {
        const otherRows = await tx
          .select({
            reimbursementTransactionId: reimbursementAllocations.reimbursementTransactionId,
            amountCents: reimbursementAllocations.amountCents,
          })
          .from(reimbursementAllocations)
          .where(
            and(
              eq(reimbursementAllocations.userId, uid),
              inArray(reimbursementAllocations.reimbursementTransactionId, reimbIds),
              ne(reimbursementAllocations.expenseTransactionId, expenseTransactionId),
            ),
          );
        for (const r of otherRows) {
          otherAllocatedByReimbursement[r.reimbursementTransactionId] =
            (otherAllocatedByReimbursement[r.reimbursementTransactionId] ?? 0) +
            Number(r.amountCents);
        }
      }

      const check = validateExpenseReimbursements({
        expenseSplits,
        links,
        reimbursementAmountById,
        otherAllocatedByReimbursement,
      });
      if (!check.ok) return { ok: false, error: check.error } as const;

      await replaceAllocationsForExpense(tx, uid, expenseTransactionId, links);
      return { ok: true } as const;
    });

    if (!result.ok) return { ok: false, error: result.error };
    revalidate();
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Falha ao salvar reembolso" };
  }
}
