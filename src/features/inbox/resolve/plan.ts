// Decisões puras (e a leitura de fatura) compartilhadas por `linkEntry` e `applyChange`.
import { bankReferenceMonth } from "@/features/ai/bank-invoice";
import { classifyInvoiceRisk, invoiceEffect, riskLabel } from "@/features/ai/risk";
import { deriveInvoiceStatus } from "@/features/cards/invoice-status";
import type { CardInfo, InvoiceInfo, ResolveStore, TxRow } from "./context";

export type EntryDates = {
  date: string;
  effectiveDate: string;
  installmentNumber: number | null;
};

export type Diff = {
  amountCents?: { from: number; to: number };
  date?: { from: number | string; to: string };
};

export const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Parcela k > 1 em que o emissor repete a data da compra (`effectiveDate ≠ date`): a data do
 * lançamento do Bill vale (decisão 2 da spec) e só o valor muda.
 */
export function keepsBillDate(e: EntryDates): boolean {
  return (e.installmentNumber ?? 0) > 1 && e.effectiveDate !== e.date;
}

export function planChange(e: EntryDates, t: TxRow, newAmount: number, newDate: string) {
  const targetDate = keepsBillDate(e) ? t.date : newDate;
  const amountChanged = newAmount !== t.amountCents;
  const dateChanged = targetDate !== t.date;
  const diff: { amountCents?: { from: number; to: number }; date?: { from: string; to: string } } =
    {};
  if (amountChanged) diff.amountCents = { from: t.amountCents, to: newAmount };
  if (dateChanged) diff.date = { from: t.date, to: targetDate };
  return { targetDate, amountChanged, dateChanged, diff };
}

const BECOMES = {
  paid: "ela continua paga",
  partial: "ela fica parcialmente paga",
  unpaid: "ela deixa de estar paga",
} as const;

export function describeRisk(inv: InvoiceInfo, delta: number): string | null {
  const status = deriveInvoiceStatus(
    { paidCents: inv.paidCents, totalCents: inv.totalCents, referenceMonth: inv.referenceMonth },
    inv.closingDay,
  );
  if (classifyInvoiceRisk(status) !== "alert") return null;
  const eff = invoiceEffect(inv, delta);
  const month = `${inv.referenceMonth.slice(5, 7)}/${inv.referenceMonth.slice(0, 4)}`;
  return `${riskLabel(status)} (${month}): o total passa de ${brl(inv.totalCents)} para ${brl(eff.totalCents)} e ${BECOMES[eff.becomes]}.`;
}

export type RiskAssessment = {
  needsConfirm: boolean;
  message: string | null;
  card: CardInfo | null;
};

// Efeito da mudança de valor/data de uma compra de cartão nas faturas envolvidas.
export async function assessRisk(
  store: ResolveStore,
  userId: string,
  t: TxRow,
  newAmount: number,
  plan: { targetDate: string; amountChanged: boolean; dateChanged: boolean },
): Promise<RiskAssessment> {
  if (!t.creditCardId) return { needsConfirm: false, message: null, card: null };
  const card = await store.getCard(userId, t.creditCardId);
  if (!card || (!plan.amountChanged && !plan.dateChanged)) {
    return { needsConfirm: false, message: null, card };
  }

  const current = t.invoiceId ? await store.getInvoiceById(userId, t.invoiceId) : null;
  const targetRef = plan.dateChanged ? bankReferenceMonth(plan.targetDate, card.closingDay) : null;
  const target = targetRef ? await store.findInvoice(userId, t.creditCardId, targetRef) : current;

  const moves: { inv: InvoiceInfo; delta: number }[] = [];
  const sameInvoice = !plan.dateChanged || (current && target && current.id === target.id);
  if (sameInvoice) {
    if (current && plan.amountChanged)
      moves.push({ inv: current, delta: newAmount - t.amountCents });
  } else {
    if (current) moves.push({ inv: current, delta: -t.amountCents });
    if (target) moves.push({ inv: target, delta: newAmount });
  }

  const messages = moves
    .map((m) => describeRisk(m.inv, m.delta))
    .filter((m): m is string => m !== null);
  return {
    needsConfirm: messages.length > 0,
    message: messages.length ? messages.join(" ") : null,
    card,
  };
}
