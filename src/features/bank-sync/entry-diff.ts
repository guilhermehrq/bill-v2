import type { BankEntryRow } from "@/db/schema";
import { entryHash, type NormalizedEntry } from "./normalize";

export type EntryChangeFields = {
  date: string;
  amountCents: number;
  descriptionRaw: string;
};

export type UpsertDecision =
  | { kind: "insert" }
  | { kind: "refresh-pending" }
  | { kind: "silent-update" }
  | { kind: "changed"; before: EntryChangeFields; after: EntryChangeFields }
  | { kind: "inherit"; supersedes: string }
  | { kind: "unchanged" };

const RESOLVED = new Set(["linked", "created", "ignored", "changed"]);

function changeFields(e: { date: string; amountCents: number; descriptionRaw: string }) {
  return { date: e.date, amountCents: e.amountCents, descriptionRaw: e.descriptionRaw };
}

export function decideUpsert(input: {
  incoming: NormalizedEntry;
  existing: BankEntryRow | null;
  resolvedByFingerprint: BankEntryRow | null;
  cutoff: string;
}): UpsertDecision | { kind: "skip-before-cutoff" } {
  const { incoming, existing, resolvedByFingerprint, cutoff } = input;

  // A data efetiva (e não a repetida pelo emissor) é a que vale para o corte.
  if (incoming.effectiveDate < cutoff) return { kind: "skip-before-cutoff" };

  if (!existing) {
    if (resolvedByFingerprint && RESOLVED.has(resolvedByFingerprint.status)) {
      return { kind: "inherit", supersedes: resolvedByFingerprint.id };
    }
    return { kind: "insert" };
  }

  if (existing.status === "pending") return { kind: "refresh-pending" };

  if (entryHash(incoming) === existing.lastPayloadHash) return { kind: "unchanged" };

  // Ignorada pelo usuário: não há lançamento do Bill para comparar, então o banco editar
  // só atualiza o payload guardado (sem a aba "Alterados").
  if (existing.status === "ignored") return { kind: "silent-update" };

  const before = changeFields(existing);
  const after = changeFields(incoming);
  const relevant =
    before.date !== after.date ||
    before.amountCents !== after.amountCents ||
    before.descriptionRaw !== after.descriptionRaw;
  if (relevant) return { kind: "changed", before, after };

  return existing.bankStatus !== incoming.bankStatus
    ? { kind: "silent-update" }
    : { kind: "unchanged" };
}
