import { and, between, eq, gte, isNull, or, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { creditCardInvoices, transactions, type BankEntryRow } from "@/db/schema";
import type { Band } from "./score";

export type CandidateTx = {
  id: string;
  date: string;
  amountCents: number;
  description: string;
  type: "income" | "expense" | "transfer";
  installmentNumber: number | null;
  installmentTotal: number | null;
  isPlanned: boolean;
  invoiceReferenceMonth: string | null;
};

export type ScoredCandidate = {
  transactionId: string;
  score: number;
  band: Band;
  explanation: string;
};

const WINDOW_DAYS = 7;
const INSTALLMENT_WINDOW_DAYS = 45;
const MAX_PER_ENTRY = 3;

function shiftDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

// Filtro dos candidatos de vínculo. Sempre com o userId, só do corte em diante (data do
// próprio lançamento do Bill) e só os que ainda não têm origem bancária.
export function candidateWhere(entry: BankEntryRow, cutoff: string): SQL {
  const span = entry.installmentNumber !== null ? INSTALLMENT_WINDOW_DAYS : WINDOW_DAYS;
  const incoming = entry.direction === "in";
  const sameDirection = incoming
    ? or(
        eq(transactions.type, "income"),
        and(eq(transactions.type, "transfer"), eq(transactions.transferDirection, "in")),
      )
    : or(
        eq(transactions.type, "expense"),
        and(eq(transactions.type, "transfer"), eq(transactions.transferDirection, "out")),
      );
  const destination = entry.accountId
    ? eq(transactions.accountId, entry.accountId)
    : eq(transactions.creditCardId, entry.creditCardId!);
  return and(
    eq(transactions.userId, entry.userId),
    destination,
    gte(transactions.date, cutoff),
    isNull(transactions.sourceExternalId),
    sameDirection,
    between(
      transactions.date,
      shiftDays(entry.effectiveDate, -span),
      shiftDays(entry.effectiveDate, span),
    ),
  )!;
}

export async function loadCandidates(
  userId: string,
  entry: BankEntryRow,
  cutoff: string,
): Promise<CandidateTx[]> {
  if (entry.userId !== userId) return [];
  const rows = await db
    .select({
      id: transactions.id,
      date: transactions.date,
      amountCents: transactions.amountCents,
      description: transactions.description,
      type: transactions.type,
      installmentNumber: transactions.installmentNumber,
      installmentTotal: transactions.installmentTotal,
      installmentOfId: transactions.installmentOfId,
      recurrenceId: transactions.recurrenceId,
      invoiceReferenceMonth: creditCardInvoices.referenceMonth,
    })
    .from(transactions)
    .leftJoin(creditCardInvoices, eq(creditCardInvoices.id, transactions.invoiceId))
    .where(candidateWhere(entry, cutoff));
  return rows.map((r) => ({
    id: r.id,
    date: r.date,
    amountCents: r.amountCents,
    description: r.description,
    type: r.type as CandidateTx["type"],
    installmentNumber: r.installmentNumber,
    installmentTotal: r.installmentTotal,
    // Prevista = gerada pelo Bill (sem origem bancária) como parcela ou recorrência.
    isPlanned: r.installmentOfId !== null || r.installmentNumber === 1 || r.recurrenceId !== null,
    invoiceReferenceMonth: r.invoiceReferenceMonth,
  }));
}

// Atribuição gulosa pela maior nota: um lançamento do Bill é candidato de no máximo uma
// entrada. A ordem de `entries` (mais antiga primeiro) desempata.
export function assignCandidates(
  entries: { entryId: string; candidates: ScoredCandidate[] }[],
): Map<string, ScoredCandidate[]> {
  const pairs = entries.flatMap((e, order) =>
    e.candidates.map((c) => ({ entryId: e.entryId, order, c })),
  );
  pairs.sort((a, b) => b.c.score - a.c.score || a.order - b.order);

  const claimedBy = new Map<string, string>(); // transactionId -> entryId
  const assigned = new Map<string, ScoredCandidate>();
  for (const p of pairs) {
    if (assigned.has(p.entryId) || claimedBy.has(p.c.transactionId)) continue;
    assigned.set(p.entryId, p.c);
    claimedBy.set(p.c.transactionId, p.entryId);
  }

  const out = new Map<string, ScoredCandidate[]>();
  for (const e of entries) {
    const first = assigned.get(e.entryId);
    const rest = [...e.candidates]
      .sort((a, b) => b.score - a.score)
      .filter((c) => c !== first && !claimedBy.has(c.transactionId));
    out.set(e.entryId, (first ? [first, ...rest] : rest).slice(0, MAX_PER_ENTRY));
  }
  return out;
}
