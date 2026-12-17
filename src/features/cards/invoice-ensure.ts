import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { creditCardInvoices } from "@/db/schema";
import { computeInvoiceDates } from "./invoice-dates";

export async function getOrCreateInvoiceId(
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
