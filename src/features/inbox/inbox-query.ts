import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { bankEntries, type BankEntryRow } from "@/db/schema";
import type { Suggestion } from "./analyze";

export type InboxTab = "pending" | "changed" | "missing" | "ignored" | "resolved";

export type InboxFilters = {
  tab: InboxTab;
  destination?: string; // id da conta ou do cartão
  confidence?: string;
  action?: string;
};

// Linha da caixa de entrada. Deliberadamente sem `raw` nem hashes: é o que a tela recebe.
export type InboxRow = {
  id: string;
  status: string;
  date: string;
  effectiveDate: string;
  amountCents: number;
  direction: "in" | "out";
  descriptionRaw: string;
  merchantKey: string;
  installmentNumber: number | null;
  installmentTotal: number | null;
  bankStatus: string;
  accountId: string | null;
  creditCardId: string | null;
  suggestion: Suggestion | null;
  pairEntryId: string | null;
  resolvedTransactionId: string | null;
  previousStatus: string | null;
  changeBefore: unknown;
  changeAfter: unknown;
};

export function toInboxRow(r: BankEntryRow): InboxRow {
  return {
    id: r.id,
    status: r.status,
    date: r.date,
    effectiveDate: r.effectiveDate,
    amountCents: r.amountCents,
    direction: r.direction as "in" | "out",
    descriptionRaw: r.descriptionRaw,
    merchantKey: r.merchantKey,
    installmentNumber: r.installmentNumber,
    installmentTotal: r.installmentTotal,
    bankStatus: r.bankStatus,
    accountId: r.accountId,
    creditCardId: r.creditCardId,
    suggestion: (r.suggestion as Suggestion | null) ?? null,
    pairEntryId: r.pairEntryId,
    resolvedTransactionId: r.resolvedTransactionId,
    previousStatus: r.previousStatus,
    changeBefore: r.changeBefore,
    changeAfter: r.changeAfter,
  };
}

const TAB_STATUS: Record<InboxTab, string[]> = {
  pending: ["pending"],
  changed: ["changed"],
  missing: ["missing"],
  ignored: ["ignored"],
  resolved: ["linked", "created"],
};

export function inboxWhere(userId: string, f: InboxFilters, today: string): SQL {
  const clauses: (SQL | undefined)[] = [
    eq(bankEntries.userId, userId),
    inArray(bankEntries.status, TAB_STATUS[f.tab]),
    // Entradas com data futura só entram na triagem quando a data chega.
    f.tab === "pending" ? sql`${bankEntries.date} <= ${today}` : undefined,
    f.destination
      ? or(eq(bankEntries.accountId, f.destination), eq(bankEntries.creditCardId, f.destination))
      : undefined,
    f.confidence ? sql`${bankEntries.suggestion}->>'confidence' = ${f.confidence}` : undefined,
    f.action ? sql`${bankEntries.suggestion}->>'action' = ${f.action}` : undefined,
  ];
  return and(...clauses)!;
}
