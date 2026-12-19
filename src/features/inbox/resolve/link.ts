// Vínculo de uma entrada do banco a um lançamento que já existe no Bill (spec §4).
import type { BankEntryRow } from "@/db/schema";
import { bankReferenceMonth } from "@/features/ai/bank-invoice";
import type { SplitInput } from "@/features/transactions/split-amounts";
import type { UpdateTransactionInput } from "@/features/transactions/schemas";
import {
  CLAIM_LOST,
  fail,
  resolveDeps,
  type ActionResult,
  type ResolveDeps,
  type TxRow,
} from "./context";
import { assessRisk, brl, planChange } from "./plan";

export type LinkParams = {
  transactionId: string;
  acceptDiff: boolean;
  confirmedRisk: boolean;
  splits?: SplitInput[];
};

function sameDestination(e: BankEntryRow, t: TxRow): boolean {
  return e.accountId ? t.accountId === e.accountId : t.creditCardId === e.creditCardId;
}

function sameDirection(e: BankEntryRow, t: TxRow): boolean {
  if (e.direction === "out") {
    return t.type === "expense" || (t.type === "transfer" && t.transferDirection === "out");
  }
  return t.type === "income" || (t.type === "transfer" && t.transferDirection === "in");
}

const sum = (s: SplitInput[]) => s.reduce((a, c) => a + c.amountCents, 0);

// Revalida tudo na hora: o cliente só diz qual lançamento, o resto vem do banco de dados.
async function validate(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  transactionId: string,
) {
  const cutoff = await d.store.getCutoff(userId, entry);
  if (!cutoff) return fail("A conta desta entrada não tem data de corte configurada.");
  if (entry.effectiveDate < cutoff) return fail("Esta entrada é anterior à data de corte.");
  const t = await d.store.getTransaction(userId, transactionId);
  if (!t) return fail("Lançamento não encontrado.");
  if (t.date < cutoff) return fail("O lançamento é anterior à data de corte.");
  if (t.sourceExternalId) return fail("Este lançamento já está ligado a uma entrada do banco.");
  if (!sameDestination(entry, t)) return fail("O lançamento é de outra conta ou cartão.");
  if (!sameDirection(entry, t)) return fail("O lançamento tem sentido diferente do da entrada.");
  return { ok: true as const, t };
}

export async function linkEntry(
  userId: string,
  entryId: string,
  p: LinkParams,
  deps?: ResolveDeps,
): Promise<ActionResult<{ transactionId: string }>> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "pending");
  if (!entry) return fail(CLAIM_LOST);

  try {
    const res = await doLink(d, userId, entry, p);
    if (!res.ok) await d.store.releaseEntry(userId, entryId, "pending");
    return res;
  } catch (e) {
    await d.store.releaseEntry(userId, entryId, "pending");
    return fail(e instanceof Error ? e.message : "Falha ao vincular");
  }
}

async function doLink(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  p: LinkParams,
): Promise<ActionResult<{ transactionId: string }>> {
  const v = await validate(d, userId, entry, p.transactionId);
  if (!v.ok) return v;
  const t = v.t;

  const plan = planChange(entry, t, entry.amountCents, entry.date);
  if ((plan.amountChanged || plan.dateChanged) && !p.acceptDiff) {
    return fail("O banco informa valor ou data diferentes do lançamento: confirme a diferença.");
  }

  let categories: SplitInput[] | undefined;
  if (plan.amountChanged && t.type !== "transfer") {
    const splits = await d.store.countSplits(userId, t.id);
    if (p.splits) {
      if (sum(p.splits) !== entry.amountCents) {
        return fail(`As divisões precisam somar ${brl(entry.amountCents)}.`);
      }
      categories = p.splits;
    } else if (splits > 1) {
      return fail("O lançamento tem várias categorias: informe as divisões para o novo valor.");
    }
  }

  const risk = await assessRisk(d.store, userId, t, entry.amountCents, plan);
  if (risk.needsConfirm && !p.confirmedRisk) {
    return fail(risk.message ?? "A fatura afetada exige confirmação.");
  }

  const input: UpdateTransactionInput = {};
  if (plan.amountChanged) input.amountCents = entry.amountCents;
  if (plan.dateChanged || !t.isPaid) input.date = plan.targetDate;
  if (!t.isPaid) input.isPaid = true;
  if (categories) input.categories = categories;
  if (plan.dateChanged && t.creditCardId && risk.card) {
    // Regra do banco: o trigger não decide, a fatura vai explícita.
    input.invoiceId = await d.ensureInvoice(
      userId,
      t.creditCardId,
      bankReferenceMonth(plan.targetDate, risk.card.closingDay),
      risk.card.closingDay,
      risk.card.dueDay,
    );
  }

  const importId = await d.store.getImportId(userId, entry.connectionId);
  const extraFor = (externalId: string) => ({
    sourceExternalId: externalId,
    ...(importId ? { importId } : {}),
  });

  const res = await d.updateTransaction(userId, t.id, input, extraFor(entry.externalId));
  if (!res.ok) return fail(res.error);

  const pairLinked = await linkPair(d, userId, entry, t, extraFor);

  await d.store.updateEntry(userId, entry.id, {
    status: "linked",
    resolvedTransactionId: t.id,
    resolvedAt: new Date(),
    resolution: { kind: "link", transactionId: t.id, acceptedDiff: plan.diff, pair: pairLinked },
  });
  return { ok: true, data: { transactionId: t.id } };
}

// Transferência: o outro lado do par (e a sua entrada, se o banco também a informou) vinculam junto.
async function linkPair(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  t: TxRow,
  extraFor: (externalId: string) => { sourceExternalId: string; importId?: string },
): Promise<boolean> {
  if (t.type !== "transfer" || !t.transferPairId || !entry.pairEntryId) return false;
  const pairEntry = await d.store.claimEntry(userId, entry.pairEntryId, "pending");
  if (!pairEntry) return false;
  try {
    const pt = await d.store.getTransaction(userId, t.transferPairId);
    if (!pt || pt.sourceExternalId) throw new Error("par indisponível");
    const r = await d.updateTransaction(userId, pt.id, {}, extraFor(pairEntry.externalId));
    if (!r.ok) throw new Error(r.error);
    await d.store.updateEntry(userId, pairEntry.id, {
      status: "linked",
      resolvedTransactionId: pt.id,
      resolvedAt: new Date(),
      resolution: { kind: "link", transactionId: pt.id, viaPair: entry.id },
    });
    return true;
  } catch {
    await d.store.releaseEntry(userId, pairEntry.id, "pending");
    return false;
  }
}

export type LinkPreview = {
  diff: { amountCents?: { from: number; to: number }; date?: { from: string; to: string } };
  risk: { needsConfirm: boolean; message: string | null };
  needsSplitAdjust: boolean;
};

// Só leitura: o que mudaria se o usuário vinculasse esta entrada a este lançamento.
export async function previewLink(
  userId: string,
  entryId: string,
  transactionId: string,
  deps?: ResolveDeps,
): Promise<LinkPreview> {
  const d = await resolveDeps(deps);
  const entry = await d.store.getEntry(userId, entryId);
  if (!entry) throw new Error("Entrada não encontrada.");
  const t = await d.store.getTransaction(userId, transactionId);
  if (!t) throw new Error("Lançamento não encontrado.");

  const plan = planChange(entry, t, entry.amountCents, entry.date);
  const risk = await assessRisk(d.store, userId, t, entry.amountCents, plan);
  const splits =
    plan.amountChanged && t.type !== "transfer" ? await d.store.countSplits(userId, t.id) : 1;
  return {
    diff: plan.diff,
    risk: { needsConfirm: risk.needsConfirm, message: risk.message },
    needsSplitAdjust: splits > 1,
  };
}
