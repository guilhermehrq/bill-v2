import { trigramSimilarity } from "@/lib/trigram";
import { merchantKey } from "./merchant-key";

export type Band = "high" | "medium" | "low";

export type ScoreInput = {
  entry: {
    effectiveDate: string;
    amountCents: number;
    merchantKey: string;
    installmentNumber: number | null;
    installmentTotal: number | null;
    direction: "in" | "out";
  };
  candidate: {
    date: string;
    amountCents: number;
    description: string;
    installmentNumber: number | null;
    installmentTotal: number | null;
    isPlanned: boolean;
    invoiceMonthDate?: string;
  };
};

// Pesos e faixas da spec §4.
export const SCORE_WEIGHTS = {
  amountExact: 50,
  amountClose: 30,
  dateWithin1: 20,
  dateWithin3: 12,
  dateWithin7: 5,
  similarityMax: 20,
  sameInstallment: 20,
  planned: 5,
  windowDays: 7,
  closeAbsoluteCents: 100,
  closeRatio: 0.01,
  high: 80,
  medium: 60,
  low: 40,
} as const;

const W = SCORE_WEIGHTS;

export function bandOf(score: number): Band | null {
  if (score >= W.high) return "high";
  if (score >= W.medium) return "medium";
  if (score >= W.low) return "low";
  return null;
}

const dayNumber = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);
const monthIndex = (iso: string) => {
  const [y = 0, m = 1] = iso.split("-").map(Number);
  return y * 12 + (m - 1);
};
const brl = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;
const stripInstallmentSuffix = (d: string) => d.replace(/\s*\(\d+\/\d+\)\s*$/, "");

export function scoreCandidate(
  i: ScoreInput,
): { score: number; band: Band; explanation: string } | null {
  const { entry, candidate } = i;
  const bothInstallment =
    entry.installmentNumber !== null &&
    entry.installmentTotal !== null &&
    candidate.installmentNumber !== null &&
    candidate.installmentTotal !== null;

  // Número de parcela diferente quando os dois têm: não é o mesmo lançamento.
  if (
    entry.installmentNumber !== null &&
    candidate.installmentNumber !== null &&
    entry.installmentNumber !== candidate.installmentNumber
  ) {
    return null;
  }

  const days = Math.abs(dayNumber(entry.effectiveDate) - dayNumber(candidate.date));
  if (bothInstallment && candidate.invoiceMonthDate) {
    // Parcela: a janela é o mês de fatura do candidato ±1.
    if (Math.abs(monthIndex(entry.effectiveDate) - monthIndex(candidate.invoiceMonthDate)) > 1)
      return null;
  } else if (days > W.windowDays) {
    return null;
  }

  const parts: string[] = [];
  let score = 0;

  const diff = Math.abs(entry.amountCents - candidate.amountCents);
  if (diff === 0) {
    score += W.amountExact;
    parts.push("mesmo valor");
  } else if (diff <= Math.max(W.closeAbsoluteCents, Math.round(entry.amountCents * W.closeRatio))) {
    score += W.amountClose;
    parts.push(`valor diferente em ${brl(diff)}`);
  } else {
    // Valor fora da tolerância: não é candidato (a spec não vincula por data e nome apenas).
    return null;
  }

  if (days === 0) {
    score += W.dateWithin1;
    parts.push("mesma data");
  } else if (days <= 1) {
    score += W.dateWithin1;
    parts.push("data com 1 dia de diferença");
  } else if (days <= 3) {
    score += W.dateWithin3;
    parts.push(`data com ${days} dias de diferença`);
  } else if (days <= W.windowDays) {
    score += W.dateWithin7;
    parts.push(`data com ${days} dias de diferença`);
  }

  const sim = trigramSimilarity(
    entry.merchantKey,
    merchantKey(stripInstallmentSuffix(candidate.description)),
  );
  score += sim * W.similarityMax;
  if (sim >= 0.5) parts.push("descrição parecida");

  if (
    bothInstallment &&
    entry.installmentNumber === candidate.installmentNumber &&
    entry.installmentTotal === candidate.installmentTotal
  ) {
    score += W.sameInstallment;
    parts.push(`parcela ${entry.installmentNumber}/${entry.installmentTotal} igual`);
  }

  if (candidate.isPlanned) score += W.planned;

  const rounded = Math.round(score);
  const band = bandOf(rounded);
  if (!band) return null;
  return { score: rounded, band, explanation: parts.join(", ") };
}
