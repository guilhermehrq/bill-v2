import { trigramSimilarity } from "@/lib/trigram";
import { merchantKey } from "./merchant-key";

export type SpecialSuggestion =
  | { action: "payInvoice"; invoiceId: string; linkToTransactionId?: string; pairEntryId?: string }
  | { action: "ignorePayment"; pairEntryId: string }
  | { action: "invoiceShort"; invoiceId: string; missingCents: number }
  | { action: "transfer"; pairEntryId: string | null; destinationAccountId: string | null }
  | { action: "createRefund"; likelyPurchaseId: string | null }
  | { action: "createInstallments"; from: number; total: number }
  | { action: "createOneInstallment"; offerRest: { from: number; total: number } | null };

export type SpecialEntry = {
  id: string;
  accountId: string | null;
  creditCardId: string | null;
  amountCents: number;
  direction: "in" | "out";
  effectiveDate: string;
  descriptionRaw: string;
  merchantKey: string;
  installmentNumber: number | null;
  installmentTotal: number | null;
};

export type CounterEntry = {
  id: string;
  accountId: string | null;
  creditCardId: string | null;
  amountCents: number;
  direction: "in" | "out";
  effectiveDate: string;
  descriptionRaw: string;
};

// Contexto já consultado (a consulta real está em special-queries.ts).
export type SpecialCtx = {
  // Faturas em aberto dos cartões vinculados.
  invoices: { invoiceId: string; cardId: string; outstandingCents: number; dueDate: string }[];
  // Pagamentos lançados à mão (tag pagamento-fatura, sem origem bancária).
  manualPayments: { id: string; accountId: string; amountCents: number; date: string }[];
  // Outras entradas da caixa com o mesmo valor e perto da data.
  counterEntries: CounterEntry[];
  // Compras recentes (despesas) do mesmo cartão.
  recentCardPurchases: { id: string; amountCents: number; date: string; description: string }[];
  // Já existe candidato de vínculo para esta entrada (transferência, estorno e parcela cedem).
  hasLinkCandidate: boolean;
};

const PAYMENT_WINDOW_DAYS = 5;
const TRANSFER_WINDOW_DAYS = 2;
const SHORT_TOLERANCE = 1.2;
const REFUND_SIMILARITY = 0.4;
const INVOICE_WORDS = /fatura|cart[aã]o/i;
const TRANSFER_WORDS = /transfer[eê]ncia|\bted\b|\bdoc\b/i;

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const daysBetween = (a: string, b: string) => Math.abs(dayNumber(a) - dayNumber(b));
const closest = <T>(items: T[], date: (t: T) => string, to: string): T | undefined =>
  [...items].sort((a, b) => daysBetween(date(a), to) - daysBetween(date(b), to))[0];

function detectInvoicePayment(entry: SpecialEntry, ctx: SpecialCtx): SpecialSuggestion | null {
  if (entry.direction !== "out" || entry.accountId === null) return null;
  const pattern = INVOICE_WORDS.test(entry.descriptionRaw);
  const near = ctx.invoices.filter(
    (i) =>
      i.outstandingCents > 0 && daysBetween(i.dueDate, entry.effectiveDate) <= PAYMENT_WINDOW_DAYS,
  );
  const exact = near.filter((i) => i.outstandingCents === entry.amountCents);
  const partial = near.filter((i) => entry.amountCents < i.outstandingCents && pattern);
  const short = near.filter(
    (i) =>
      entry.amountCents > i.outstandingCents &&
      (pattern || entry.amountCents <= i.outstandingCents * SHORT_TOLERANCE),
  );

  const pay =
    closest(exact, (i) => i.dueDate, entry.effectiveDate) ??
    closest(partial, (i) => i.dueDate, entry.effectiveDate);
  if (pay) {
    const manual = ctx.manualPayments.find(
      (m) =>
        m.accountId === entry.accountId &&
        m.amountCents === entry.amountCents &&
        daysBetween(m.date, entry.effectiveDate) <= PAYMENT_WINDOW_DAYS,
    );
    // O crédito que o cartão mostra para este pagamento é resolvido junto com ele.
    const credit = closest(
      ctx.counterEntries.filter(
        (c) =>
          c.creditCardId === pay.cardId &&
          c.direction === "in" &&
          c.amountCents === entry.amountCents &&
          daysBetween(c.effectiveDate, entry.effectiveDate) <= PAYMENT_WINDOW_DAYS,
      ),
      (c) => c.effectiveDate,
      entry.effectiveDate,
    );
    return {
      action: "payInvoice",
      invoiceId: pay.invoiceId,
      ...(manual ? { linkToTransactionId: manual.id } : {}),
      ...(credit ? { pairEntryId: credit.id } : {}),
    };
  }
  const tooShort = closest(short, (i) => i.dueDate, entry.effectiveDate);
  if (tooShort) {
    return {
      action: "invoiceShort",
      invoiceId: tooShort.invoiceId,
      missingCents: entry.amountCents - tooShort.outstandingCents,
    };
  }
  return null;
}

export function detectSpecialCase(entry: SpecialEntry, ctx: SpecialCtx): SpecialSuggestion | null {
  const payment = detectInvoicePayment(entry, ctx);
  if (payment) return payment;

  // Crédito no cartão que espelha o pagamento feito pela conta.
  if (entry.direction === "in" && entry.creditCardId !== null) {
    const pair = closest(
      ctx.counterEntries.filter(
        (c) =>
          c.accountId !== null &&
          c.direction === "out" &&
          c.amountCents === entry.amountCents &&
          daysBetween(c.effectiveDate, entry.effectiveDate) <= PAYMENT_WINDOW_DAYS,
      ),
      (c) => c.effectiveDate,
      entry.effectiveDate,
    );
    if (pair) return { action: "ignorePayment", pairEntryId: pair.id };
  }

  // Daqui em diante, havendo candidato de vínculo, o vínculo vence.
  if (ctx.hasLinkCandidate) return null;

  if (entry.accountId !== null) {
    const counter = closest(
      ctx.counterEntries.filter(
        (c) =>
          c.accountId !== null &&
          c.accountId !== entry.accountId &&
          c.direction !== entry.direction &&
          c.amountCents === entry.amountCents &&
          daysBetween(c.effectiveDate, entry.effectiveDate) <= TRANSFER_WINDOW_DAYS,
      ),
      (c) => c.effectiveDate,
      entry.effectiveDate,
    );
    if (counter) {
      return {
        action: "transfer",
        pairEntryId: counter.id,
        destinationAccountId: counter.accountId,
      };
    }
    // Só um lado enxergado: descrição explícita de transferência, o usuário escolhe o destino.
    if (TRANSFER_WORDS.test(entry.descriptionRaw)) {
      return { action: "transfer", pairEntryId: null, destinationAccountId: null };
    }
    return null;
  }

  if (entry.creditCardId !== null) {
    if (entry.direction === "in") {
      const purchase = closest(
        ctx.recentCardPurchases.filter(
          (p) =>
            p.amountCents === entry.amountCents &&
            trigramSimilarity(entry.merchantKey, merchantKey(p.description)) >= REFUND_SIMILARITY,
        ),
        (p) => p.date,
        entry.effectiveDate,
      );
      return purchase ? { action: "createRefund", likelyPurchaseId: purchase.id } : null;
    }
    const k = entry.installmentNumber;
    const n = entry.installmentTotal;
    if (k !== null && n !== null && n >= 2 && k >= 1 && k <= n) {
      if (k === 1) return { action: "createInstallments", from: 1, total: n };
      return {
        action: "createOneInstallment",
        offerRest: k < n ? { from: k + 1, total: n } : null,
      };
    }
  }
  return null;
}
