// Núcleos das ações de transação: recebem o `userId` (a casca de servidor tira da sessão)
// e não chamam `revalidatePath`. `sourceExternalId`/`importId` só entram pelo parâmetro
// `extra`, nunca pelos schemas públicos, para o cliente não conseguir defini-los.
import { and, eq, gte, inArray, lt, ne, or } from "drizzle-orm";
import { db } from "@/db";
import {
  creditCardInvoices,
  creditCards,
  recurrences,
  reimbursementAllocations,
  transactions,
  transactionCategorySplits,
} from "@/db/schema";
import { accounts } from "@/db/schema";
import { getOrCreateInvoiceId } from "@/features/cards/invoice-ensure";
import {
  createIncomeOrExpenseSchema,
  createTransferSchema,
  updateTransactionSchema,
  type CreateTransactionInput,
  type UpdateTransactionInput,
  type DeleteScope,
} from "./schemas";
import { buildInstallmentSplits, type SplitInput } from "./split-amounts";
import { insertSplits, replaceSplits, primaryCategoryId } from "./category-splits";
export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export type TransactionExtra = {
  sourceExternalId?: string;
  importId?: string;
  invoiceId?: string | null;
  /** só em transferência: origem bancária do lado de destino (o do par) */
  pairSourceExternalId?: string;
};

export async function createTransactionForUser(
  uid: string,
  input: CreateTransactionInput,
  extra: TransactionExtra = {},
): Promise<ActionResult<{ id: string; ids: string[] }>> {
  if (input.type === "transfer") {
    const parsed = createTransferSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
    }
    const { sourceAccountId, destinationAccountId, amountCents, description, date, notes, tags } =
      parsed.data;

    try {
      const [source, dest] = await db.transaction(async (tx) => {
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
            sourceExternalId: extra.sourceExternalId ?? null,
            importId: extra.importId ?? null,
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
            sourceExternalId: extra.pairSourceExternalId ?? null,
            importId: extra.importId ?? null,
          })
          .returning({ id: transactions.id });
        if (!destRow) throw new Error("Falha ao criar transferência (destino)");

        await tx
          .update(transactions)
          .set({ transferPairId: destRow.id, updatedAt: new Date() })
          .where(eq(transactions.id, srcRow.id));

        return [srcRow, destRow] as const;
      });

      return { ok: true, data: { id: source.id, ids: [source.id, dest.id] } };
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
    const inst = await createInstallmentsForUser(
      uid,
      {
        creditCardId,
        invoiceId: extra.invoiceId !== undefined ? extra.invoiceId : (invoiceId ?? null),
        categories,
        description,
        amountCents,
        date,
        notes: notes || null,
        tags: tags ?? [],
        installmentTotal,
      },
      { sourceExternalId: extra.sourceExternalId, importId: extra.importId },
    );
    if (inst.ids.length === 0) return { ok: false, error: "Falha ao criar parcelamento" };
    return { ok: true, data: { id: inst.ids[0]!, ids: inst.ids } };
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
        invoiceId: extra.invoiceId !== undefined ? extra.invoiceId : (invoiceId ?? null),
        // Card transactions default to isPaid=true; they'll be reconciled when the invoice is paid.
        isPaid: creditCardId ? true : isPaid,
        paidAt: (creditCardId ? true : isPaid) ? date : null,
        notes: notes || null,
        tags: tags ?? [],
        sourceExternalId: extra.sourceExternalId ?? null,
        importId: extra.importId ?? null,
      })
      .returning({ id: transactions.id });
    if (!row) throw new Error("Falha ao criar transação");
    await insertSplits(tx, uid, row.id, categories);
    return row.id;
  });

  return { ok: true, data: { id: newId, ids: [newId] } };
}

export async function updateTransactionForUser(
  uid: string,
  id: string,
  input: UpdateTransactionInput,
  extra: Pick<TransactionExtra, "sourceExternalId" | "importId"> = {},
): Promise<ActionResult> {
  const parsed = updateTransactionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  // Check if this is a transfer — transfers mirror updates to both rows
  // so the pair stays in sync (except for accountId, which is unique per row).
  const [existing] = await db
    .select({
      type: transactions.type,
      pairId: transactions.transferPairId,
      amountCents: transactions.amountCents,
      date: transactions.date,
      installmentOfId: transactions.installmentOfId,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
      recurrenceId: transactions.recurrenceId,
    })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .limit(1);

  if (!existing) return { ok: false, error: "Transação não encontrada" };

  const scope = parsed.data.scope ?? "only";

  const isInstallmentRow = (existing.installmentTotal ?? 0) > 1;

  const updates: Partial<typeof transactions.$inferInsert> = { updatedAt: new Date() };
  if (parsed.data.description !== undefined) {
    // A descrição de parcelas é carregada sem o sufixo "(n/total)"; reconstrói o
    // sufixo da própria parcela editada para manter a numeração consistente.
    updates.description =
      isInstallmentRow && existing.installmentNumber != null
        ? `${stripInstallmentSuffix(parsed.data.description)} (${existing.installmentNumber}/${existing.installmentTotal})`
        : parsed.data.description;
  }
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
  // Origem bancária: só pelo parâmetro interno, nunca pelo schema público.
  if (extra.sourceExternalId !== undefined) perRowUpdates.sourceExternalId = extra.sourceExternalId;
  if (extra.importId !== undefined) perRowUpdates.importId = extra.importId;

  const targetIds = existing.type === "transfer" && existing.pairId ? [id, existing.pairId] : [id];

  try {
    await db.transaction(async (tx) => {
      // Guard reimbursement invariants on edit: an existing allocation must never
      // exceed the (possibly reduced) reimbursement amount or category split.
      await assertReimbursementInvariant(
        tx,
        uid,
        id,
        parsed.data.amountCents ?? Number(existing.amountCents),
        parsed.data.categories ?? null,
        parsed.data.amountCents !== undefined,
      );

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

      // Scope propagation to the rest of the group (installments or recurrence).
      // Transfers are never part of a group, so they're excluded.
      if (scope !== "only" && existing.type !== "transfer") {
        if ((existing.installmentTotal ?? 0) > 1) {
          await propagateToInstallments(tx, uid, id, existing, parsed.data, scope);
        } else if (existing.recurrenceId) {
          await propagateToRecurrence(tx, uid, id, existing, parsed.data, scope);
        }
      }
    });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Falha ao atualizar transação" };
  }

  return { ok: true, data: undefined };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

type ExistingScopeRow = {
  amountCents: number;
  date: string;
  installmentOfId: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  recurrenceId: string | null;
};

// Garante que nenhuma alocação de reembolso fica descoberta após a edição:
// o novo valor precisa cobrir o total reembolsado (lado reembolso) e cada
// categoria precisa cobrir o alocado a ela (lado despesa).
async function assertReimbursementInvariant(
  tx: Tx,
  uid: string,
  rowId: string,
  newAmountCents: number,
  newCategories: SplitInput[] | null,
  amountChanged: boolean,
): Promise<void> {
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
          eq(reimbursementAllocations.reimbursementTransactionId, rowId),
          eq(reimbursementAllocations.expenseTransactionId, rowId),
        ),
      ),
    );

  if (existingAllocs.length === 0) return;

  // As a reimbursement: the new amount must still cover its allocations.
  const asReimbTotal = existingAllocs
    .filter((a) => a.reimbursementTransactionId === rowId)
    .reduce((s, a) => s + a.amountCents, 0);
  if (asReimbTotal > 0 && newAmountCents < asReimbTotal) {
    throw new Error(
      "Esse valor é menor do que o já reembolsado em despesas vinculadas. Ajuste os vínculos primeiro.",
    );
  }

  // As an expense: each category's new split must still cover allocations to it.
  const asExpenseAllocs = existingAllocs.filter((a) => a.expenseTransactionId === rowId);
  if (asExpenseAllocs.length > 0) {
    const key = (c: string | null) => c ?? "__null__";
    let newSplits: { categoryId: string | null; amountCents: number }[];
    if (newCategories) {
      newSplits = newCategories;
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
            eq(transactionCategorySplits.transactionId, rowId),
          ),
        );
      if (amountChanged && ex.length === 1) {
        newSplits = [{ categoryId: ex[0]!.categoryId, amountCents: newAmountCents }];
      } else {
        newSplits = ex.map((s) => ({ categoryId: s.categoryId, amountCents: s.amountCents }));
      }
    }
    const newByCat = new Map<string, number>();
    for (const s of newSplits) newByCat.set(key(s.categoryId), s.amountCents);
    const allocByCat = new Map<string, number>();
    for (const a of asExpenseAllocs) {
      allocByCat.set(key(a.categoryId), (allocByCat.get(key(a.categoryId)) ?? 0) + a.amountCents);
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

// Distribui um total inteiro entre categorias na proporção dos pesos (amountCents
// das categorias editadas), somando exatamente ao total e descartando fatias nulas.
// A última categoria absorve o resto para garantir soma exata.
function splitAmountByCategories(totalCents: number, categories: SplitInput[]): SplitInput[] {
  const weightSum = categories.reduce((s, c) => s + c.amountCents, 0);
  if (weightSum <= 0 || totalCents <= 0) return [];
  const out: SplitInput[] = [];
  let allocated = 0;
  for (let i = 0; i < categories.length; i++) {
    const c = categories[i]!;
    const amt =
      i === categories.length - 1
        ? totalCents - allocated
        : Math.round((totalCents * c.amountCents) / weightSum);
    allocated += amt;
    out.push({ categoryId: c.categoryId, amountCents: amt });
  }
  return out.filter((s) => s.amountCents > 0);
}

// Propaga apenas a IDENTIDADE (descrição, observações, tags, categoria) para as
// demais parcelas do grupo. Valor e data de cada parcela permanecem intactos.
async function propagateToInstallments(
  tx: Tx,
  uid: string,
  editedId: string,
  existing: ExistingScopeRow,
  data: UpdateTransactionInput,
  scope: "future" | "all",
): Promise<void> {
  const firstId = existing.installmentOfId ?? editedId;

  const clauses = [
    eq(transactions.userId, uid),
    or(eq(transactions.id, firstId), eq(transactions.installmentOfId, firstId))!,
    ne(transactions.id, editedId),
  ];
  if (scope === "future" && existing.installmentNumber != null) {
    clauses.push(gte(transactions.installmentNumber, existing.installmentNumber));
  }

  const siblings = await tx
    .select({
      id: transactions.id,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
      amountCents: transactions.amountCents,
    })
    .from(transactions)
    .where(and(...clauses));

  const base = data.description !== undefined ? stripInstallmentSuffix(data.description) : null;

  for (const sib of siblings) {
    const rowUpdates: Partial<typeof transactions.$inferInsert> = { updatedAt: new Date() };
    if (base !== null && sib.installmentNumber != null && sib.installmentTotal != null) {
      rowUpdates.description = `${base} (${sib.installmentNumber}/${sib.installmentTotal})`;
    }
    if (data.notes !== undefined) rowUpdates.notes = data.notes ?? null;
    if (data.tags !== undefined) rowUpdates.tags = data.tags;

    // Categoria (identidade): preserva o valor da parcela, redistribuindo por categoria.
    if (data.categories !== undefined) {
      const sibSplits = splitAmountByCategories(Number(sib.amountCents), data.categories);
      if (sibSplits.length > 0) {
        await assertReimbursementInvariant(
          tx,
          uid,
          sib.id,
          Number(sib.amountCents),
          sibSplits,
          false,
        );
        await replaceSplits(tx, uid, sib.id, sibSplits);
        rowUpdates.categoryId = primaryCategoryId(sibSplits);
      }
    }

    await tx
      .update(transactions)
      .set(rowUpdates)
      .where(and(eq(transactions.id, sib.id), eq(transactions.userId, uid)));
  }
}

// Propaga TUDO (descrição, valor, categoria, observações, tags, conta/cartão) para
// as ocorrências no escopo e atualiza a regra de recorrência (para as futuras
// gerações). A data de cada ocorrência permanece intacta.
async function propagateToRecurrence(
  tx: Tx,
  uid: string,
  editedId: string,
  existing: ExistingScopeRow,
  data: UpdateTransactionInput,
  scope: "future" | "all",
): Promise<void> {
  const recId = existing.recurrenceId!;

  const clauses = [
    eq(transactions.userId, uid),
    eq(transactions.recurrenceId, recId),
    ne(transactions.id, editedId),
  ];
  if (scope === "future") {
    clauses.push(gte(transactions.date, existing.date));
  }

  const siblings = await tx
    .select({ id: transactions.id, amountCents: transactions.amountCents })
    .from(transactions)
    .where(and(...clauses));

  for (const sib of siblings) {
    const rowUpdates: Partial<typeof transactions.$inferInsert> = { updatedAt: new Date() };
    if (data.description !== undefined) rowUpdates.description = data.description;
    if (data.notes !== undefined) rowUpdates.notes = data.notes ?? null;
    if (data.tags !== undefined) rowUpdates.tags = data.tags;
    if (data.accountId !== undefined) rowUpdates.accountId = data.accountId ?? null;
    if (data.creditCardId !== undefined) rowUpdates.creditCardId = data.creditCardId ?? null;

    if (data.categories !== undefined) {
      const newAmount = data.amountCents ?? Number(sib.amountCents);
      const sibSplits = splitAmountByCategories(newAmount, data.categories);
      await assertReimbursementInvariant(
        tx,
        uid,
        sib.id,
        newAmount,
        sibSplits,
        data.amountCents !== undefined,
      );
      if (data.amountCents !== undefined) rowUpdates.amountCents = data.amountCents;
      await replaceSplits(tx, uid, sib.id, sibSplits);
      rowUpdates.categoryId = primaryCategoryId(sibSplits);
    } else if (data.amountCents !== undefined) {
      await assertReimbursementInvariant(tx, uid, sib.id, data.amountCents, null, true);
      rowUpdates.amountCents = data.amountCents;
      const sibSplits = await tx
        .select({ id: transactionCategorySplits.id })
        .from(transactionCategorySplits)
        .where(
          and(
            eq(transactionCategorySplits.userId, uid),
            eq(transactionCategorySplits.transactionId, sib.id),
          ),
        );
      if (sibSplits.length === 1) {
        await tx
          .update(transactionCategorySplits)
          .set({ amountCents: data.amountCents, updatedAt: new Date() })
          .where(
            and(
              eq(transactionCategorySplits.id, sibSplits[0]!.id),
              eq(transactionCategorySplits.userId, uid),
            ),
          );
      }
    }

    await tx
      .update(transactions)
      .set(rowUpdates)
      .where(and(eq(transactions.id, sib.id), eq(transactions.userId, uid)));
  }

  // Atualiza a regra para que futuras gerações herdem os novos valores.
  const ruleUpdates: Partial<typeof recurrences.$inferInsert> = { updatedAt: new Date() };
  if (data.description !== undefined) ruleUpdates.description = data.description;
  if (data.amountCents !== undefined) ruleUpdates.amountCents = data.amountCents;
  if (data.categories !== undefined) ruleUpdates.categoryId = primaryCategoryId(data.categories);
  if (data.accountId !== undefined) ruleUpdates.accountId = data.accountId ?? null;
  if (data.creditCardId !== undefined) ruleUpdates.creditCardId = data.creditCardId ?? null;
  await tx
    .update(recurrences)
    .set(ruleUpdates)
    .where(and(eq(recurrences.id, recId), eq(recurrences.userId, uid)));
}

// Remove o sufixo de parcela "(3/12)" do fim da descrição, se houver.
export function stripInstallmentSuffix(description: string): string {
  return description.replace(/\s*\(\d+\/\d+\)\s*$/, "");
}

export async function deleteTransactionForUser(
  uid: string,
  id: string,
  scope?: DeleteScope,
): Promise<ActionResult> {
  const [existing] = await db
    .select({
      type: transactions.type,
      pairId: transactions.transferPairId,
      date: transactions.date,
      installmentOfId: transactions.installmentOfId,
      installmentTotal: transactions.installmentTotal,
      recurrenceId: transactions.recurrenceId,
    })
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, uid)))
    .limit(1);

  if (!existing) return { ok: false, error: "Transação não encontrada" };

  // Parcelamento: exclui o grupo inteiro (cascade limpa parcelas-filhas, splits e alocações).
  if ((existing.installmentTotal ?? 0) > 1 && scope === "all") {
    const firstId = existing.installmentOfId ?? id;
    await db
      .delete(transactions)
      .where(
        and(
          eq(transactions.userId, uid),
          or(eq(transactions.id, firstId), eq(transactions.installmentOfId, firstId)),
        ),
      );
    return { ok: true, data: undefined };
  }

  // Recorrência: escopo previous / future / all.
  if (existing.recurrenceId && scope && scope !== "only") {
    const recId = existing.recurrenceId;
    if (scope === "previous") {
      await db
        .delete(transactions)
        .where(
          and(
            eq(transactions.userId, uid),
            eq(transactions.recurrenceId, recId),
            lt(transactions.date, existing.date),
          ),
        );
    } else if (scope === "future") {
      await db
        .delete(transactions)
        .where(
          and(
            eq(transactions.userId, uid),
            eq(transactions.recurrenceId, recId),
            gte(transactions.date, existing.date),
          ),
        );
      // Para de gerar novas ocorrências.
      await db
        .update(recurrences)
        .set({ active: false, updatedAt: new Date() })
        .where(and(eq(recurrences.id, recId), eq(recurrences.userId, uid)));
    } else if (scope === "all") {
      await db
        .delete(transactions)
        .where(and(eq(transactions.userId, uid), eq(transactions.recurrenceId, recId)));
      await db
        .delete(recurrences)
        .where(and(eq(recurrences.id, recId), eq(recurrences.userId, uid)));
    }
    return { ok: true, data: undefined };
  }

  // Padrão: linha única (+ par de transferência).
  const idsToDelete =
    existing.type === "transfer" && existing.pairId ? [id, existing.pairId] : [id];

  await db
    .delete(transactions)
    .where(and(inArray(transactions.id, idsToDelete), eq(transactions.userId, uid)));

  return { ok: true, data: undefined };
}

export async function createInstallmentsForUser(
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
  firstExtra: { sourceExternalId?: string; importId?: string } = {},
): Promise<{ ids: string[] }> {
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

    if (!card || !firstInvoice) return { ids: [] };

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

  const ids = await db.transaction(async (tx) => {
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
        sourceExternalId: firstExtra.sourceExternalId ?? null,
        importId: firstExtra.importId ?? null,
      })
      .returning({ id: transactions.id });

    if (!first) return [] as string[];
    const out: string[] = [first.id];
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
      if (parcel) {
        await insertSplits(tx, userId, parcel.id, perInstallment[i]!.splits);
        out.push(parcel.id);
      }
    }

    return out;
  });
  return { ids };
}

function addMonthsToReference(referenceMonth: string, months: number): string {
  // referenceMonth is YYYY-MM-DD (always day=01 from fn_assign_invoice).
  const [y, m] = referenceMonth.split("-").map(Number) as [number, number];
  const monthIndex = m - 1 + months;
  const targetYear = y + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  return `${targetYear}-${String(targetMonth + 1).padStart(2, "0")}-01`;
}

export type PayInvoiceInput = {
  invoiceId: string;
  accountId: string;
  amountCents: number;
  date: string;
};

export async function payInvoiceForUser(
  uid: string,
  input: PayInvoiceInput,
  extra: Pick<TransactionExtra, "sourceExternalId" | "importId"> = {},
): Promise<ActionResult<{ ids: string[]; invoiceCardId: string }>> {
  const { invoiceId, accountId, amountCents, date } = input;
  const [invoice] = await db
    .select({
      id: creditCardInvoices.id,
      totalCents: creditCardInvoices.totalCents,
      paidCents: creditCardInvoices.paidCents,
      cardId: creditCardInvoices.creditCardId,
      referenceMonth: creditCardInvoices.referenceMonth,
    })
    .from(creditCardInvoices)
    .where(and(eq(creditCardInvoices.id, invoiceId), eq(creditCardInvoices.userId, uid)))
    .limit(1);

  if (!invoice) return { ok: false, error: "Fatura não encontrada" };

  const total = Number(invoice.totalCents);
  const paid = Number(invoice.paidCents);
  const remaining = total - paid;
  if (remaining <= 0) return { ok: false, error: "Fatura já está paga" };
  if (amountCents > remaining) {
    return { ok: false, error: "Valor maior que o saldo devedor da fatura" };
  }

  const [account] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.userId, uid)))
    .limit(1);

  if (!account) return { ok: false, error: "Conta não encontrada" };

  const [card] = await db
    .select({ name: creditCards.name })
    .from(creditCards)
    .where(and(eq(creditCards.id, invoice.cardId), eq(creditCards.userId, uid)))
    .limit(1);

  const monthLabel = monthShort(invoice.referenceMonth);
  const description = card
    ? `Pagamento fatura ${card.name} ${monthLabel}`
    : `Pagamento fatura ${monthLabel}`;

  const newPaid = paid + amountCents;
  const newStatus = newPaid >= total ? "paid" : "partial";

  const ids = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(transactions)
      .values({
        userId: uid,
        type: "expense",
        description,
        amountCents,
        date,
        purchaseDate: date,
        accountId,
        isPaid: true,
        paidAt: date,
        notes: `Referente à fatura de ${monthLabel}`,
        tags: ["pagamento-fatura"],
        sourceExternalId: extra.sourceExternalId ?? null,
        importId: extra.importId ?? null,
      })
      .returning({ id: transactions.id });

    await tx
      .update(creditCardInvoices)
      .set({ paidCents: newPaid, status: newStatus, updatedAt: new Date() })
      .where(and(eq(creditCardInvoices.id, invoiceId), eq(creditCardInvoices.userId, uid)));
    return row ? [row.id] : [];
  });

  return { ok: true, data: { ids, invoiceCardId: invoice.cardId } };
}

function monthShort(yyyymmdd: string): string {
  const [y, m] = yyyymmdd.split("-").map(Number) as [number, number];
  const names = [
    "jan",
    "fev",
    "mar",
    "abr",
    "mai",
    "jun",
    "jul",
    "ago",
    "set",
    "out",
    "nov",
    "dez",
  ];
  return `${names[m - 1]}/${String(y).slice(-2)}`;
}
