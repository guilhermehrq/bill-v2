import { createHash } from "node:crypto";
import { addMonths, format } from "date-fns";
import type { PluggyTransaction } from "./pluggy-client";

export type NormalizedEntry = {
  externalId: string;
  providerId: string | null;
  fingerprint: string;
  date: string;
  purchaseDate: string | null;
  effectiveDate: string;
  amountCents: number;
  direction: "in" | "out";
  descriptionRaw: string;
  installmentNumber: number | null;
  installmentTotal: number | null;
  bankStatus: "PENDING" | "POSTED";
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// Horário exatamente 00:00:00Z é data de calendário (sem deslocar); qualquer outro
// horário é um instante em UTC e converte para GMT-3.
export function toBillDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Data inválida da Pluggy: ${iso}`);
  const isMidnightUtc =
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0;
  const shifted = isMidnightUtc ? d : new Date(d.getTime() - 3 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function plusMonths(isoDate: string, months: number): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  return format(addMonths(new Date(y, m - 1, d), months), "yyyy-MM-dd");
}

export function normalizeTransaction(
  tx: PluggyTransaction,
  ctx: { accountKey: string },
): NormalizedEntry {
  const date = toBillDate(tx.date);
  const meta = tx.creditCardMetadata ?? null;
  const k = meta?.installmentNumber ?? null;
  const purchaseDate = meta?.purchaseDate ? toBillDate(meta.purchaseDate) : null;
  // Alguns emissores repetem a data da compra em todas as parcelas: a data prevista
  // da parcela k é a da compra + (k-1) meses.
  const effectiveDate =
    k !== null && k > 1 && purchaseDate !== null && date === purchaseDate
      ? plusMonths(purchaseDate, k - 1)
      : date;
  const direction = tx.type === "DEBIT" ? "out" : "in";
  const amountCents = Math.round(Math.abs(tx.amount) * 100);
  return {
    externalId: tx.id,
    providerId: tx.providerId ?? null,
    fingerprint: sha([ctx.accountKey, date, amountCents, direction, tx.description].join("|")),
    date,
    purchaseDate,
    effectiveDate,
    amountCents,
    direction,
    descriptionRaw: tx.description,
    installmentNumber: k,
    installmentTotal: meta?.totalInstallments ?? null,
    bankStatus: tx.status,
  };
}

export function entryHash(e: NormalizedEntry): string {
  return sha([e.date, e.amountCents, e.direction, e.descriptionRaw, e.bankStatus].join("|"));
}
