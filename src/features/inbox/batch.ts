// Aprovação em lote (spec §7). O conjunto é sempre recalculado no servidor; a sugestão gravada
// é só uma dica e cada item é revalidado pela própria função de resolução.
import type { BankEntryRow } from "@/db/schema";
import { bankReferenceMonth } from "@/features/ai/bank-invoice";
import type { Suggestion } from "./analyze";
import type { ResolveDeps } from "./resolve/context";
import { addMonthsRef, createFromEntry } from "./resolve/create";
import { linkEntry } from "./resolve/link";
import { resolvePairOnly } from "./resolve/pay-invoice";
import { brl, describeRisk, planChange } from "./resolve/plan";
import { resolveTransfer } from "./resolve/transfer";

export type BatchAction = "link" | "create" | "createInstallments" | "ignorePayment" | "transfer";

export type BatchItem = {
  entryId: string;
  label: string;
  action: BatchAction;
  amountCents: number;
};

export type BatchPreview = { count: number; totalCents: number; items: BatchItem[] };

export interface BatchDeps {
  resolve: ResolveDeps;
  listPending(userId: string): Promise<BankEntryRow[]>;
  today: string;
}

export async function batchDeps(deps?: BatchDeps): Promise<BatchDeps> {
  if (deps) return deps;
  return (await import("./batch-deps")).createBatchDeps();
}

const ELIGIBLE = new Set<string>([
  "link",
  "create",
  "createInstallments",
  "ignorePayment",
  "transfer",
]);

// Compra no cartão: nenhuma fatura que vai receber uma linha pode ser paga, parcial ou vencida.
async function touchesRiskyInvoice(
  d: ResolveDeps,
  userId: string,
  e: BankEntryRow,
  rows: number,
): Promise<boolean> {
  if (!e.creditCardId) return false;
  const card = await d.store.getCard(userId, e.creditCardId);
  if (!card) return true;
  const ref = bankReferenceMonth(e.effectiveDate, card.closingDay);
  const delta = e.direction === "out" ? e.amountCents : -e.amountCents;
  for (let j = 0; j < rows; j++) {
    const inv = await d.store.findInvoice(userId, e.creditCardId, addMonthsRef(ref, j));
    if (inv && describeRisk(inv, delta)) return true;
  }
  return false;
}

type Eligible = { item: BatchItem; run: () => Promise<{ ok: boolean; error?: string }> };

async function classify(d: ResolveDeps, userId: string, e: BankEntryRow): Promise<Eligible | null> {
  const s = e.suggestion as Suggestion | null;
  if (!s || s.confidence !== "high" || !ELIGIBLE.has(s.action)) return null;
  const text = e.descriptionRaw;
  const money = brl(e.amountCents);
  const base = { entryId: e.id, amountCents: e.amountCents };

  switch (s.action) {
    case "link": {
      const top = s.candidates[0];
      if (!top) return null;
      const t = await d.store.getTransaction(userId, top.transactionId);
      if (!t) return null;
      const plan = planChange(e, t, e.amountCents, e.date);
      if (plan.amountChanged || plan.dateChanged) return null;
      return {
        item: {
          ...base,
          action: "link",
          label: `Vincular "${text}" (${money}) ao lançamento existente`,
        },
        run: () =>
          linkEntry(
            userId,
            e.id,
            { transactionId: top.transactionId, acceptDiff: false, confirmedRisk: false },
            d,
          ),
      };
    }
    case "create":
    case "createInstallments": {
      // Sem nome ou categoria sugeridos, quem decide é o usuário.
      if (!s.name?.trim() || !s.categoryId) return null;
      const total = e.installmentTotal ?? 0;
      const number = e.installmentNumber ?? 0;
      const isInst = s.action === "createInstallments";
      if (isInst && !(total > 1 && number >= 1)) return null;
      const rows = isInst ? (number === 1 ? total : total - number + 1) : 1;
      if (await touchesRiskyInvoice(d, userId, e, rows)) return null;
      const name = s.name.trim();
      return {
        item: {
          ...base,
          action: s.action,
          label: isInst
            ? `Criar "${name}" parcelado (${number}/${total}, ${money})`
            : `Criar "${name}" (${money})`,
        },
        run: () =>
          createFromEntry(
            userId,
            e.id,
            {
              name,
              categories: [{ categoryId: s.categoryId, amountCents: e.amountCents }],
              confirmedRisk: false,
              ...(isInst
                ? { installments: number === 1 ? ("all" as const) : ("thisAndRest" as const) }
                : {}),
            },
            d,
          ),
      };
    }
    case "ignorePayment":
      if (!e.creditCardId) return null;
      return {
        item: {
          ...base,
          action: "ignorePayment",
          label: `Ignorar crédito de pagamento de fatura (${money})`,
        },
        run: () => resolvePairOnly(userId, e.id, d),
      };
    case "transfer":
      if (!s.pairEntryId) return null;
      return {
        item: {
          ...base,
          action: "transfer",
          label: `Registrar transferência entre contas (${money})`,
        },
        run: () => resolveTransfer(userId, e.id, {}, d),
      };
    default:
      return null;
  }
}

async function eligibleSet(userId: string, deps: BatchDeps): Promise<Eligible[]> {
  const rows = (await deps.listPending(userId))
    .filter((e) => e.userId === userId && e.status === "pending" && e.date <= deps.today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const out: Eligible[] = [];
  const pairSeen = new Set<string>();
  for (const e of rows) {
    // As duas pontas de uma transferência viram um só item (a primeira aplica o par inteiro).
    if (pairSeen.has(e.id)) continue;
    const c = await classify(deps.resolve, userId, e);
    if (!c) continue;
    if (c.item.action === "transfer" && e.pairEntryId) pairSeen.add(e.pairEntryId);
    out.push(c);
  }
  return out;
}

export async function previewBatch(userId: string, deps?: BatchDeps): Promise<BatchPreview> {
  const d = await batchDeps(deps);
  const items = (await eligibleSet(userId, d)).map((c) => c.item);
  return { count: items.length, totalCents: items.reduce((s, i) => s + i.amountCents, 0), items };
}

export type BatchResult =
  | { ok: true; data: { applied: number; skipped: { entryId: string; reason: string }[] } }
  | { ok: false; error: string };

export async function confirmBatch(
  userId: string,
  input: { entryIds: string[]; expected: { count: number; totalCents: number } },
  deps?: BatchDeps,
): Promise<BatchResult> {
  const d = await batchDeps(deps);
  const set = await eligibleSet(userId, d);
  const totalCents = set.reduce((s, c) => s + c.item.amountCents, 0);
  const sameIds =
    set.length === input.entryIds.length &&
    set.every((c) => input.entryIds.includes(c.item.entryId));
  if (set.length !== input.expected.count || totalCents !== input.expected.totalCents || !sameIds) {
    return {
      ok: false,
      error: "A lista mudou desde que você a viu. Revise o lote de novo antes de aprovar.",
    };
  }

  let applied = 0;
  const skipped: { entryId: string; reason: string }[] = [];
  for (const c of set) {
    try {
      const r = await c.run();
      if (r.ok) applied++;
      else
        skipped.push({ entryId: c.item.entryId, reason: r.error ?? "Não foi possível aplicar." });
    } catch (e) {
      skipped.push({
        entryId: c.item.entryId,
        reason: e instanceof Error ? e.message : "Não foi possível aplicar.",
      });
    }
  }
  return { ok: true, data: { applied, skipped } };
}
