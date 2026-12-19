"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { payInvoiceForUser } from "@/features/transactions/core";
import {
  listInvoicesForCard,
  listOpenInvoicesForCard,
  type InvoiceNavItem,
} from "./invoice-queries";

type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export async function listOpenInvoicesAction(
  cardId: string,
): Promise<ActionResult<InvoiceNavItem[]>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };
  const invoices = await listOpenInvoicesForCard(uid, cardId);
  return { ok: true, data: invoices };
}

export async function listInvoicesAction(cardId: string): Promise<ActionResult<InvoiceNavItem[]>> {
  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };
  const invoices = await listInvoicesForCard(uid, cardId);
  return { ok: true, data: invoices };
}

async function requireUserId(): Promise<string | { error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Não autenticado" };
  return user.id;
}

const payInvoiceSchema = z.object({
  invoiceId: z.string().uuid(),
  accountId: z.string().uuid(),
  amountCents: z.number().int().positive("Valor precisa ser maior que zero"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
});
type PayInvoiceInput = z.infer<typeof payInvoiceSchema>;

export async function payInvoiceAction(input: PayInvoiceInput): Promise<ActionResult> {
  const parsed = payInvoiceSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.errors[0]?.message ?? "Dados inválidos" };
  }

  const uid = await requireUserId();
  if (typeof uid !== "string") return { ok: false, error: uid.error };

  const r = await payInvoiceForUser(uid, parsed.data);
  if (!r.ok) return r;

  revalidatePath("/cartoes");
  revalidatePath(`/cartoes/${r.data.invoiceCardId}`);
  revalidatePath("/");
  revalidatePath("/extrato");

  return { ok: true, data: undefined };
}
