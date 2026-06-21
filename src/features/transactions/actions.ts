"use server";

import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import {
  creditCardInvoices,
  creditCards,
  reimbursementAllocations,
  transactions,
  transactionCategorySplits,
} from "@/db/schema";
import { createClient } from "@/lib/supabase/server";
import { computeInvoiceDates } from "@/features/cards/invoice-dates";
import {
  createIncomeOrExpenseSchema,
  createTransferSchema,
  updateTransactionSchema,
  reimbursementAllocationsInputSchema,
  expenseReimbursementsInputSchema,
  type CreateTransactionInput,
  type UpdateTransactionInput,
} from "./schemas";
import { buildInstallmentSplits, type SplitInput } from "./split-amounts";
import { insertSplits, replaceSplits, primaryCategoryId } from "./category-splits";
import { validateAllocations, validateExpenseReimbursements } from "./reimbursements";
import {
  loadExpenseSplitsByIds,
  replaceAllocationsForExpense,
  replaceAllocationsForReimbursement,
} from "./allocation-writes";

type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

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
}

export async function createTransactionAction(
  input: CreateTransactionInput,
): Promise<ActionResult<{ id: string }>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  if (input.type === "transfer") {
    const parsed = createTransferSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
    }
    const { sourceAccountId, destinationAccountId, amountCents, description, date, notes, tags } =
      parsed.data;

    try {
      const [source] = await db.transaction(async (tx) => {
        const [srcRow] = await tx
          .insert(transactions)
          .values({
            userId: uid,
            type: "transfer",
            description,
            amountCents,
            date,
            purchaseDate: date,
            accountId: sourceAccountId,
            transferDirection: "out",
            notes: notes || null,
            tags: tags ?? [],
            isPaid: true,
          })
          .returning({ id: transactions.id });
        if (!srcRow) throw new Error("Falha ao criar transferência (origem)");

        const [destRow] = await tx
          .insert(transactions)
          .values({
            userId: uid,
            type: "transfer",
            description,
            amountCents,
            date,
            purchaseDate: date,
            accountId: destinationAccountId,
            transferDirection: "in",
            transferPairId: srcRow.id,
            notes: notes || null,
            tags: tags ?? [],
            isPaid: true,
          })
          .returning({ id: transactions.id });
        if (!destRow) throw new Error("Falha ao criar transferência (destino)");

        await tx
          .update(transactions)
          .set({ transferPairId: destRow.id, updatedAt: new Date() })
          .where(eq(transactions.id, srcRow.id));

        return [srcRow, destRow] as const;
      });

      revalidate();
      return { ok: true, data: { id: source.id } };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Falha ao criar transferência" };
    }
  }

  const parsed = createIncomeOrExpenseSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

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

  // Installments: split amount across N rows with distributable cents.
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
        // purchase_date is filled by trigger; the explicit value is a no-op safety net.
        purchaseDate: date,
        accountId: accountId ?? null,
        creditCardId: creditCardId ?? null,
        categoryId: primaryCategoryId(categories), // dual-write (Fase 1)
        // When invoiceId is set, fn_assign_invoice trigger respects it (early return).
        invoiceId: invoiceId ?? null,
        // Card transactions default to isPaid=true; they'll be reconciled when the invoice is paid.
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
}

export async function updateTransactionAction(
  id: string,
  input: UpdateTransactionInput,
): Promise<ActionResult> {
  const parsed = updateTransactionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  // Check if this is a transfer — transfers mirror updates to both rows
  // so the pair stays in sync (except for accountId, which is unique per row).
  const [existing] = await db
    .select({
      type: transactions.type,
      pairId: transactions.transferPairId,
      amountCents: transactions.amountCents,
    })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .limit(1);

  if (!existing) return { ok: false, error: "Transação não encontrada" };

  const updates: Partial<typeof transactions.$inferInsert> = { updatedAt: new Date() };
  if (parsed.data.description !== undefined) updates.description = parsed.data.description;
  if (parsed.data.amountCents !== undefined) updates.amountCents = parsed.data.amountCents;
  if (parsed.data.date !== undefined) updates.date = parsed.data.date;
  if (parsed.data.isPaid !== undefined) {
    updates.isPaid = parsed.data.isPaid;
    updates.paidAt = parsed.data.isPaid ? (parsed.data.date ?? undefined) : null;
  }
  if (parsed.data.notes !== undefined) updates.notes = parsed.data.notes ?? null;
  if (parsed.data.tags !== undefined) updates.tags = parsed.data.tags;

  // accountId / creditCardId / invoiceId are per-row (transfers mirror the rest only).
  const perRowUpdates = { ...updates };
  if (parsed.data.accountId !== undefined) perRowUpdates.accountId = parsed.data.accountId ?? null;
  if (parsed.data.creditCardId !== undefined)
    perRowUpdates.creditCardId = parsed.data.creditCardId ?? null;
  if (parsed.data.invoiceId !== undefined) perRowUpdates.invoiceId = parsed.data.invoiceId ?? null;

  const targetIds = existing.type === "transfer" && existing.pairId ? [id, existing.pairId] : [id];

  try {
    await db.transaction(async (tx) => {
      // Guard reimbursement invariants on edit: an existing allocation must never
      // exceed the (possibly reduced) reimbursement amount or category split.
      const existingAllocs = await tx
        .select({
          reimbursementTransactionId: reimbursementAllocations.reimbursementTransactionId,
          expenseTransactionId: reimbursementAllocations.expenseTransactionId,
          categoryId: reimbursementAllocations.categoryId,
          amountCents: reimbursementAllocations.amountCents,
        })
        .from(reimbursementAllocations)
        .where(
          and(
            eq(reimbursementAllocations.userId, uid),
            or(
              eq(reimbursementAllocations.reimbursementTransactionId, id),
              eq(reimbursementAllocations.expenseTransactionId, id),
            ),
          ),
        );

      if (existingAllocs.length > 0) {
        const newAmount = parsed.data.amountCents ?? Number(existing.amountCents);

        // As a reimbursement: the new amount must still cover its allocations.
        const asReimbTotal = existingAllocs
          .filter((a) => a.reimbursementTransactionId === id)
          .reduce((s, a) => s + a.amountCents, 0);
        if (asReimbTotal > 0 && newAmount < asReimbTotal) {
          throw new Error(
            "Esse valor é menor do que o já reembolsado em despesas vinculadas. Ajuste os vínculos primeiro.",
          );
        }

        // As an expense: each category's new split must still cover allocations to it.
        const asExpenseAllocs = existingAllocs.filter((a) => a.expenseTransactionId === id);
        if (asExpenseAllocs.length > 0) {
          const key = (c: string | null) => c ?? "__null__";
          // Determine the new per-category split amounts this update will produce.
          let newSplits: { categoryId: string | null; amountCents: number }[];
          if (parsed.data.categories !== undefined) {
            newSplits = parsed.data.categories;
          } else {
            const ex = await tx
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
            if (parsed.data.amountCents !== undefined && ex.length === 1) {
              newSplits = [{ categoryId: ex[0]!.categoryId, amountCents: parsed.data.amountCents }];
            } else {
              newSplits = ex.map((s) => ({ categoryId: s.categoryId, amountCents: s.amountCents }));
            }
          }
          const newByCat = new Map<string, number>();
          for (const s of newSplits) newByCat.set(key(s.categoryId), s.amountCents);
          const allocByCat = new Map<string, number>();
          for (const a of asExpenseAllocs) {
            allocByCat.set(
              key(a.categoryId),
              (allocByCat.get(key(a.categoryId)) ?? 0) + a.amountCents,
            );
          }
          for (const [cat, allocated] of allocByCat) {
            if ((newByCat.get(cat) ?? 0) < allocated) {
              throw new Error(
                "A alteração deixaria uma categoria com gasto menor do que o já reembolsado. Ajuste os reembolsos primeiro.",
              );
            }
          }
        }
      }

      if (existing.type === "transfer" && existing.pairId) {
        // For the edited row apply account change, for the mirror keep its account but sync the rest.
        await tx
          .update(transactions)
          .set(perRowUpdates)
          .where(and(eq(transactions.id, id), eq(transactions.userId, uid)));
        await tx
          .update(transactions)
          .set(updates)
          .where(and(eq(transactions.id, existing.pairId), eq(transactions.userId, uid)));
      } else {
        await tx
          .update(transactions)
          .set(perRowUpdates)
          .where(and(inArray(transactions.id, targetIds), eq(transactions.userId, uid)));
      }

      if (existing.type !== "transfer") {
        if (parsed.data.categories !== undefined) {
          const cats = parsed.data.categories;
          const finalAmount = parsed.data.amountCents ?? Number(existing.amountCents);
          const sum = cats.reduce((s, c) => s + c.amountCents, 0);
          if (sum !== finalAmount) throw new Error("Soma das categorias difere do valor total");
          await replaceSplits(tx, uid, id, cats);
          await tx
            .update(transactions)
            .set({ categoryId: primaryCategoryId(cats), updatedAt: new Date() })
            .where(and(eq(transactions.id, id), eq(transactions.userId, uid)));
        } else if (parsed.data.amountCents !== undefined) {
          // Amount is changing but no categories sent — fix up the single split to keep
          // the invariant SUM(splits.amount_cents) === transactions.amount_cents.
          const existingSplits = await tx
            .select({
              id: transactionCategorySplits.id,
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
          if (existingSplits.length >= 2) {
            throw new Error(
              "Para alterar o valor de uma transação dividida, ajuste as categorias.",
            );
          }
          if (existingSplits.length === 1) {
            const split = existingSplits[0]!;
            await tx
              .update(transactionCategorySplits)
              .set({ amountCents: parsed.data.amountCents, updatedAt: new Date() })
              .where(
                and(
                  eq(transactionCategorySplits.id, split.id),
                  eq(transactionCategorySplits.userId, uid),
                ),
              );
            // Keep category_id dual-write consistent.
            await tx
              .update(transactions)
              .set({ categoryId: split.categoryId, updatedAt: new Date() })
              .where(and(eq(transactions.id, id), eq(transactions.userId, uid)));
          }
        }
      }
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Falha ao atualizar transação" };
  }

  revalidate();
  return { ok: true, data: undefined };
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

  return {
    ok: true,
    data: {
      id: row.id,
      description: row.description,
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

export async function deleteTransactionAction(id: string): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const [existing] = await db
    .select({ type: transactions.type, pairId: transactions.transferPairId })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .limit(1);

  if (!existing) return { ok: false, error: "Transação não encontrada" };

  const idsToDelete =
    existing.type === "transfer" && existing.pairId ? [id, existing.pairId] : [id];

  await db
    .delete(transactions)
    .where(and(inArray(transactions.id, idsToDelete), eq(transactions.userId, uid)));

  revalidate();
  return { ok: true, data: undefined };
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

async function createInstallments(
  userId: string,
  params: {
    creditCardId: string;
    invoiceId: string | null;
    categories: SplitInput[];
    description: string;
    amountCents: number;
    date: string;
    notes: string | null;
    tags: string[];
    installmentTotal: number;
  },
): Promise<string | null> {
  const { installmentTotal, categories } = params;
  const perInstallment = buildInstallmentSplits(categories, installmentTotal);
  const amounts = perInstallment.map((p) => p.amountCents);

  const [year, month, day] = params.date.split("-").map(Number) as [number, number, number];
  const installmentDates: string[] = [];
  for (let i = 0; i < installmentTotal; i++) {
    const d = new Date(year, month - 1 + i, day);
    // Clamp to last day of month if day overflowed.
    const lastDayOfTargetMonth = new Date(year, month + i, 0).getDate();
    if (d.getDate() !== day) d.setDate(lastDayOfTargetMonth);
    installmentDates.push(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    );
  }

  // When the user explicitly chose an invoice for the first installment, derive the
  // subsequent invoices by walking +i months from that reference month. Without this
  // step the BEFORE INSERT trigger picks each invoice from the installment date, which
  // ignores the user's choice (e.g. purchase right on the closing day landing on the
  // previous month's invoice).
  const explicitInvoiceIds: (string | null)[] = new Array(installmentTotal).fill(null);
  if (params.invoiceId) {
    const [card] = await db
      .select({
        closingDay: creditCards.closingDay,
        dueDay: creditCards.dueDay,
      })
      .from(creditCards)
      .where(and(eq(creditCards.id, params.creditCardId), eq(creditCards.userId, userId)))
      .limit(1);
    const [firstInvoice] = await db
      .select({ referenceMonth: creditCardInvoices.referenceMonth })
      .from(creditCardInvoices)
      .where(
        and(eq(creditCardInvoices.id, params.invoiceId), eq(creditCardInvoices.userId, userId)),
      )
      .limit(1);

    if (!card || !firstInvoice) return null;

    explicitInvoiceIds[0] = params.invoiceId;
    for (let i = 1; i < installmentTotal; i++) {
      const refMonth = addMonthsToReference(firstInvoice.referenceMonth, i);
      const id = await getOrCreateInvoiceId(
        userId,
        params.creditCardId,
        refMonth,
        card.closingDay,
        card.dueDay,
      );
      explicitInvoiceIds[i] = id;
    }
  }

  return await db.transaction(async (tx) => {
    const firstDate = installmentDates[0]!;
    const [first] = await tx
      .insert(transactions)
      .values({
        userId,
        type: "expense",
        description: `${params.description} (1/${installmentTotal})`,
        amountCents: amounts[0]!,
        date: firstDate,
        purchaseDate: firstDate,
        creditCardId: params.creditCardId,
        invoiceId: explicitInvoiceIds[0],
        categoryId: primaryCategoryId(perInstallment[0]!.splits),
        isPaid: true,
        installmentNumber: 1,
        installmentTotal,
        notes: params.notes,
        tags: params.tags,
      })
      .returning({ id: transactions.id });

    if (!first) return null;
    await insertSplits(tx, userId, first.id, perInstallment[0]!.splits);

    for (let i = 1; i < installmentTotal; i++) {
      const [parcel] = await tx
        .insert(transactions)
        .values({
          userId,
          type: "expense",
          description: `${params.description} (${i + 1}/${installmentTotal})`,
          amountCents: amounts[i]!,
          date: installmentDates[i]!,
          // purchase_date is copied from the first row by trigger fn_set_purchase_date.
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

    return first.id;
  });
}

function addMonthsToReference(referenceMonth: string, months: number): string {
  // referenceMonth is YYYY-MM-DD (always day=01 from fn_assign_invoice).
  const [y, m] = referenceMonth.split("-").map(Number) as [number, number];
  const monthIndex = m - 1 + months;
  const targetYear = y + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  return `${targetYear}-${String(targetMonth + 1).padStart(2, "0")}-01`;
}

async function getOrCreateInvoiceId(
  userId: string,
  cardId: string,
  referenceMonth: string,
  closingDay: number,
  dueDay: number,
): Promise<string> {
  const [existing] = await db
    .select({ id: creditCardInvoices.id })
    .from(creditCardInvoices)
    .where(
      and(
        eq(creditCardInvoices.userId, userId),
        eq(creditCardInvoices.creditCardId, cardId),
        eq(creditCardInvoices.referenceMonth, referenceMonth),
      ),
    )
    .limit(1);
  if (existing) return existing.id;

  const { closingDate, dueDate } = computeInvoiceDates(referenceMonth, closingDay, dueDay);
  const [created] = await db
    .insert(creditCardInvoices)
    .values({
      userId,
      creditCardId: cardId,
      referenceMonth,
      closingDate,
      dueDate,
      status: "open",
    })
    .onConflictDoNothing({
      target: [creditCardInvoices.creditCardId, creditCardInvoices.referenceMonth],
    })
    .returning({ id: creditCardInvoices.id });

  if (created) return created.id;

  // Race condition: another connection inserted between the SELECT and INSERT.
  const [reread] = await db
    .select({ id: creditCardInvoices.id })
    .from(creditCardInvoices)
    .where(
      and(
        eq(creditCardInvoices.userId, userId),
        eq(creditCardInvoices.creditCardId, cardId),
        eq(creditCardInvoices.referenceMonth, referenceMonth),
      ),
    )
    .limit(1);
  if (!reread) throw new Error("Falha ao localizar fatura");
  return reread.id;
}
