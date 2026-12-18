// Resoluções sem criação: ignorar, aplicar mudança do banco, manter como está, sumidas.
import type { BankEntryRow } from "@/db/schema";
import { bankReferenceMonth } from "@/features/ai/bank-invoice";
import type { UpdateTransactionInput } from "@/features/transactions/schemas";
import {
  CLAIM_LOST,
  fail,
  resolveDeps,
  type ActionResult,
  type EntryStatus,
  type ResolveDeps,
} from "./context";
import { assessRisk, planChange } from "./plan";

type Change = { date: string; amountCents: number; descriptionRaw: string };

// Um erro no meio da resolução nunca deixa a entrada presa em `resolving`.
async function guarded(
  d: ResolveDeps,
  userId: string,
  entryId: string,
  back: EntryStatus,
  fn: () => Promise<ActionResult>,
): Promise<ActionResult> {
  try {
    const r = await fn();
    if (!r.ok) await d.store.releaseEntry(userId, entryId, back);
    return r;
  } catch (e) {
    await d.store.releaseEntry(userId, entryId, back);
    return fail(e instanceof Error ? e.message : "Falha ao resolver a entrada");
  }
}

const ok = (): ActionResult => ({ ok: true, data: undefined });

function backStatus(e: BankEntryRow): EntryStatus {
  return e.previousStatus === "created" ? "created" : "linked";
}

export async function ignoreEntry(
  userId: string,
  entryId: string,
  p?: { pairToo?: boolean },
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "pending");
  if (!entry) return fail(CLAIM_LOST);
  return guarded(d, userId, entryId, "pending", async () => {
    if (p?.pairToo && entry.pairEntryId) {
      const pair = await d.store.claimEntry(userId, entry.pairEntryId, "pending");
      if (pair) {
        await d.store.updateEntry(userId, pair.id, {
          status: "ignored",
          resolvedAt: new Date(),
          resolution: { kind: "ignore", viaPair: entry.id },
        });
      }
    }
    await d.store.updateEntry(userId, entryId, {
      status: "ignored",
      resolvedAt: new Date(),
      resolution: { kind: "ignore", pairToo: Boolean(p?.pairToo) },
    });
    return ok();
  });
}

// Aplica à transação do Bill o que o banco passou a informar (valor e data; a descrição fica).
export async function applyChange(
  userId: string,
  entryId: string,
  p: { confirmedRisk: boolean },
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "changed");
  if (!entry) return fail(CLAIM_LOST);
  return guarded(d, userId, entryId, "changed", async () => {
    const after = entry.changeAfter as Change | null;
    if (!after || !entry.resolvedTransactionId) {
      return fail("Esta entrada não tem uma mudança para aplicar.");
    }
    const t = await d.store.getTransaction(userId, entry.resolvedTransactionId);
    if (!t) return fail("O lançamento desta entrada não existe mais.");

    const plan = planChange(entry, t, after.amountCents, after.date);
    if (plan.amountChanged && t.type !== "transfer") {
      if ((await d.store.countSplits(userId, t.id)) > 1) {
        return fail(
          "O lançamento tem várias categorias: ajuste as divisões na edição ou mantenha como está.",
        );
      }
    }
    const risk = await assessRisk(d.store, userId, t, after.amountCents, plan);
    if (risk.needsConfirm && !p.confirmedRisk) {
      return fail(risk.message ?? "A fatura afetada exige confirmação.");
    }

    const input: UpdateTransactionInput = {};
    if (plan.amountChanged) input.amountCents = after.amountCents;
    if (plan.dateChanged) input.date = plan.targetDate;
    if (plan.dateChanged && t.creditCardId && risk.card) {
      input.invoiceId = await d.ensureInvoice(
        userId,
        t.creditCardId,
        bankReferenceMonth(plan.targetDate, risk.card.closingDay),
        risk.card.closingDay,
        risk.card.dueDay,
      );
    }
    if (Object.keys(input).length > 0) {
      const r = await d.updateTransaction(userId, t.id, input);
      if (!r.ok) return fail(r.error);
    }

    await d.store.updateEntry(userId, entryId, {
      status: backStatus(entry),
      date: after.date,
      effectiveDate: entry.effectiveDate === entry.date ? after.date : entry.effectiveDate,
      amountCents: after.amountCents,
      descriptionRaw: after.descriptionRaw,
      changeBefore: null,
      changeAfter: null,
      previousStatus: null,
    });
    return ok();
  });
}

export async function keepAsIs(
  userId: string,
  entryId: string,
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "changed");
  if (!entry) return fail(CLAIM_LOST);
  return guarded(d, userId, entryId, "changed", async () => {
    await d.store.updateEntry(userId, entryId, {
      status: backStatus(entry),
      changeBefore: null,
      changeAfter: null,
      previousStatus: null,
    });
    return ok();
  });
}

// Só aqui, num chamado explícito do usuário, uma transação do Bill é apagada por causa do banco.
export async function confirmMissingDelete(
  userId: string,
  entryId: string,
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "missing");
  if (!entry) return fail(CLAIM_LOST);
  return guarded(d, userId, entryId, "missing", async () => {
    if (entry.resolvedTransactionId) {
      const r = await d.deleteTransaction(userId, entry.resolvedTransactionId, "only");
      if (!r.ok) return fail(r.error);
    }
    await d.store.updateEntry(userId, entryId, {
      status: "ignored",
      resolvedTransactionId: null,
      resolvedAt: new Date(),
      resolution: { kind: "missing-deleted" },
    });
    return ok();
  });
}

export async function keepMissing(
  userId: string,
  entryId: string,
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "missing");
  if (!entry) return fail(CLAIM_LOST);
  return guarded(d, userId, entryId, "missing", async () => {
    await d.store.updateEntry(userId, entryId, {
      status: "ignored",
      resolvedAt: new Date(),
      resolution: { kind: "missing-kept" },
    });
    return ok();
  });
}
