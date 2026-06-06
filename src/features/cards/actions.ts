"use server";

import { and, eq, gte, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { creditCardInvoices, creditCards } from "@/db/schema";
import { createClient } from "@/lib/supabase/server";
import { computeInvoiceDates } from "./invoice-dates";
import {
  createCardSchema,
  updateCardSchema,
  type CreateCardInput,
  type UpdateCardInput,
} from "./schemas";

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
  revalidatePath("/cartoes");
  revalidatePath("/");
  revalidatePath("/extrato");
}

export async function createCardAction(
  input: CreateCardInput,
): Promise<ActionResult<{ id: string }>> {
  const parsed = createCardSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const [row] = await db
    .insert(creditCards)
    .values({
      userId: uid,
      name: parsed.data.name,
      brand: parsed.data.brand || null,
      limitCents: parsed.data.limitCents,
      closingDay: parsed.data.closingDay,
      dueDay: parsed.data.dueDay,
      defaultAccountId: parsed.data.defaultAccountId ?? null,
      color: parsed.data.color ?? null,
      icon: parsed.data.icon ?? null,
    })
    .returning({ id: creditCards.id });

  if (!row) return { ok: false, error: "Falha ao criar cartão" };

  revalidate();
  return { ok: true, data: { id: row.id } };
}

export async function updateCardAction(id: string, input: UpdateCardInput): Promise<ActionResult> {
  const parsed = updateCardSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const [current] = await db
    .select({ closingDay: creditCards.closingDay, dueDay: creditCards.dueDay })
    .from(creditCards)
    .where(and(eq(creditCards.id, id), eq(creditCards.userId, uid)))
    .limit(1);

  if (!current) return { ok: false, error: "Cartão não encontrado" };

  const updates: Partial<typeof creditCards.$inferInsert> = { updatedAt: new Date() };
  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.brand !== undefined) updates.brand = parsed.data.brand || null;
  if (parsed.data.limitCents !== undefined) updates.limitCents = parsed.data.limitCents;
  if (parsed.data.closingDay !== undefined) updates.closingDay = parsed.data.closingDay;
  if (parsed.data.dueDay !== undefined) updates.dueDay = parsed.data.dueDay;
  if (parsed.data.defaultAccountId !== undefined)
    updates.defaultAccountId = parsed.data.defaultAccountId ?? null;
  if (parsed.data.color !== undefined) updates.color = parsed.data.color ?? null;
  if (parsed.data.icon !== undefined) updates.icon = parsed.data.icon ?? null;

  await db
    .update(creditCards)
    .set(updates)
    .where(and(eq(creditCards.id, id), eq(creditCards.userId, uid)));

  // Invoice closing/due dates are frozen at creation time from the card's
  // closing_day/due_day. When those change, realign invoices that haven't
  // closed yet so they reflect the new cycle; already-closed/paid faturas keep
  // the dates they really closed on.
  const newClosingDay = updates.closingDay ?? current.closingDay;
  const newDueDay = updates.dueDay ?? current.dueDay;
  if (newClosingDay !== current.closingDay || newDueDay !== current.dueDay) {
    await realignOpenInvoiceDates(uid, id, newClosingDay, newDueDay);
  }

  revalidate();
  return { ok: true, data: undefined };
}

// Recomputes closing_date/due_date for a card's invoices that have not closed
// yet (closing date today or later) and are not fully paid. Past/paid invoices
// are left untouched so history reflects when they actually closed.
async function realignOpenInvoiceDates(
  userId: string,
  cardId: string,
  closingDay: number,
  dueDay: number,
): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const invoices = await db
    .select({
      id: creditCardInvoices.id,
      referenceMonth: creditCardInvoices.referenceMonth,
    })
    .from(creditCardInvoices)
    .where(
      and(
        eq(creditCardInvoices.userId, userId),
        eq(creditCardInvoices.creditCardId, cardId),
        gte(creditCardInvoices.closingDate, today),
        sql`(${creditCardInvoices.totalCents} = 0 OR ${creditCardInvoices.paidCents} < ${creditCardInvoices.totalCents})`,
      ),
    );

  for (const invoice of invoices) {
    const { closingDate, dueDate } = computeInvoiceDates(
      invoice.referenceMonth,
      closingDay,
      dueDay,
    );
    await db
      .update(creditCardInvoices)
      .set({ closingDate, dueDate })
      .where(eq(creditCardInvoices.id, invoice.id));
  }
}

export async function setCardArchivedAction(id: string, archived: boolean): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const result = await db
    .update(creditCards)
    .set({ archived, updatedAt: new Date() })
    .where(and(eq(creditCards.id, id), eq(creditCards.userId, uid)))
    .returning({ id: creditCards.id });

  if (result.length === 0) return { ok: false, error: "Cartão não encontrado" };

  revalidate();
  return { ok: true, data: undefined };
}

export async function deleteCardAction(id: string): Promise<ActionResult> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const result = await db
    .delete(creditCards)
    .where(and(eq(creditCards.id, id), eq(creditCards.userId, uid)))
    .returning({ id: creditCards.id });

  if (result.length === 0) return { ok: false, error: "Cartão não encontrado" };

  revalidate();
  return { ok: true, data: undefined };
}
