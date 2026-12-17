import {
  createTransactionAction,
  deleteTransactionAction,
  updateTransactionAction,
} from "@/features/transactions/actions";
import type { SplitInput } from "@/features/transactions/split-amounts";
import {
  loadCurrentTransaction,
  loadInvoiceCard,
  loadInvoiceStatus,
  type CurrentTransaction,
} from "./apply-queries";
import { classifyInvoiceRisk } from "./risk";
import { insertInstallmentRow } from "./installment-row";
import {
  appliedOperationIds,
  isExpired,
  loadProposal,
  releaseOperation,
  reserveOperation,
} from "./proposals";
import type { StoredOperation } from "./schemas";
import { rescaleSplits } from "./splits";

export type Selection = {
  operationId: string;
  confirmRisk: boolean;
  overrides?: { description?: string; categoryId?: string };
};

export type OpResult = { operationId: string; ok: boolean; error?: string };

const RANK: Record<StoredOperation["type"], number> = { delete: 0, update: 1, create: 2 };

const signedAmount = (c: CurrentTransaction) =>
  c.type === "income" ? -c.amountCents : c.amountCents;

const sortSplits = (s: { categoryId: string | null; amountCents: number }[]) =>
  [...s]
    .sort((a, b) => String(a.categoryId).localeCompare(String(b.categoryId)))
    .map((x) => `${x.categoryId}:${x.amountCents}`)
    .join("|");

/** O lançamento ainda está como estava na análise? */
function unchanged(before: unknown, c: CurrentTransaction): boolean {
  const b = before as {
    description: string;
    amountCents: number;
    date: string;
    invoiceId: string | null;
    categories?: { categoryId: string | null; amountCents: number }[];
  } | null;
  if (!b) return false;
  return (
    b.description === c.description &&
    b.amountCents === signedAmount(c) &&
    b.date === c.date &&
    b.invoiceId === c.invoiceId &&
    (b.categories === undefined || sortSplits(b.categories) === sortSplits(c.categories))
  );
}

const stripSuffix = (d: string) => d.replace(/\s*\(\d+\/\d+\)\s*$/, "").trim();

/** Alguma das faturas envolvidas está paga/parcial/atrasada agora? */
async function liveRisk(
  userId: string,
  invoiceIds: (string | null | undefined)[],
): Promise<boolean> {
  for (const id of new Set(invoiceIds.filter((x): x is string => !!x))) {
    const status = await loadInvoiceStatus(userId, id);
    if (status && classifyInvoiceRisk(status) === "alert") return true;
  }
  return false;
}

const RISK_MESSAGE = "A fatura está fechada/paga agora: confirmação necessária";

export async function applyOne(
  userId: string,
  op: StoredOperation,
  sel: Selection,
): Promise<{ ok: boolean; error?: string }> {
  if (op.type === "delete" || op.type === "update") {
    const cur = await loadCurrentTransaction(userId, op.transactionId);
    if (!cur) return { ok: false, error: "Lançamento não encontrado" };
    if (!unchanged(op.before, cur))
      return { ok: false, error: "O lançamento mudou desde a análise" };
    const destination = op.type === "update" ? op.changes.invoiceId : undefined;
    if (!sel.confirmRisk && (await liveRisk(userId, [cur.invoiceId, destination]))) {
      return { ok: false, error: RISK_MESSAGE };
    }

    if (op.type === "delete") {
      if (cur.installmentNumber === 1 && cur.childCount > 0) {
        return {
          ok: false,
          error:
            "Parcela 1 com parcelas seguintes: apagar removeria a série inteira. Faça manualmente.",
        };
      }
      const r = await deleteTransactionAction(op.transactionId);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    const { changes } = op;
    let categories: SplitInput[] | undefined = changes.categories;
    if (!categories && changes.amountCents !== undefined && cur.categories.length > 1) {
      try {
        categories = rescaleSplits(cur.categories, changes.amountCents);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Falha ao reescalar divisões" };
      }
    }
    const description = sel.overrides?.description ?? changes.description;
    const r = await updateTransactionAction(op.transactionId, {
      ...(description !== undefined ? { description } : {}),
      ...(changes.amountCents !== undefined ? { amountCents: changes.amountCents } : {}),
      ...(changes.date !== undefined ? { date: changes.date } : {}),
      ...(changes.invoiceId !== undefined ? { invoiceId: changes.invoiceId } : {}),
      ...(changes.isPaid !== undefined ? { isPaid: changes.isPaid } : {}),
      ...(categories ? { categories } : {}),
      scope: "only",
    });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  }

  const f = op.fields;
  const description = (sel.overrides?.description ?? f.description).trim();
  const categoryId = sel.overrides?.categoryId ?? f.categoryId;
  if (!description) return { ok: false, error: "Informe a descrição" };
  if (!categoryId) return { ok: false, error: "Escolha a categoria" };
  const card = await loadInvoiceCard(userId, f.invoiceId);
  if (!card) return { ok: false, error: "Fatura de destino não encontrada" };
  if (!sel.confirmRisk && (await liveRisk(userId, [f.invoiceId]))) {
    return { ok: false, error: RISK_MESSAGE };
  }
  const categories: SplitInput[] = [{ categoryId, amountCents: f.amountCents }];

  if (f.installmentTotal && f.installmentTotal > 1 && f.installmentNumber) {
    try {
      await insertInstallmentRow(userId, {
        creditCardId: card.creditCardId,
        invoiceId: f.invoiceId,
        description: `${stripSuffix(description)} (${f.installmentNumber}/${f.installmentTotal})`,
        amountCents: f.amountCents,
        date: f.date,
        purchaseDate: f.date,
        categories,
        installmentNumber: f.installmentNumber,
        installmentTotal: f.installmentTotal,
        installmentOfId: null,
        type: f.kind,
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Falha ao inserir parcela" };
    }
  }

  const r = await createTransactionAction({
    type: f.kind,
    creditCardId: card.creditCardId,
    invoiceId: f.invoiceId,
    categories,
    isPaid: true,
    description,
    amountCents: f.amountCents,
    date: f.date,
    tags: [],
  });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

/** Aplica só o que o usuário aprovou, revalidando tudo no servidor. */
export async function applyOperations(
  userId: string,
  proposalId: string,
  selections: Selection[],
): Promise<{ results: OpResult[]; error?: string }> {
  const proposal = await loadProposal(userId, proposalId);
  if (!proposal) return { results: [], error: "Proposta não encontrada" };
  if (isExpired(proposal)) return { results: [], error: "Proposta expirada: refaça a análise" };

  if ("kind" in proposal.payload) return { results: [], error: "Proposta não encontrada" };
  const applied = appliedOperationIds(proposal.payload);
  const ops = new Map(proposal.payload.operations.map((o) => [o.id, o]));

  const ordered = [...selections].sort(
    (a, b) =>
      RANK[ops.get(a.operationId)?.type ?? "create"] -
      RANK[ops.get(b.operationId)?.type ?? "create"],
  );

  const results: OpResult[] = [];
  for (const sel of ordered) {
    const op = ops.get(sel.operationId);
    if (!op) {
      results.push({
        operationId: sel.operationId,
        ok: false,
        error: "Operação não existe na proposta",
      });
      continue;
    }
    if (applied.has(op.id)) {
      results.push({ operationId: op.id, ok: false, error: "Já aplicada anteriormente" });
      continue;
    }
    if (op.risk === "alert" && !sel.confirmRisk) {
      results.push({
        operationId: op.id,
        ok: false,
        error: `${op.riskLabel ?? "Fatura de risco"}: confirmação necessária`,
      });
      continue;
    }
    // Reserva atômica: duas requisições simultâneas não aplicam a mesma operação.
    if (!(await reserveOperation(userId, proposalId, op.id))) {
      results.push({ operationId: op.id, ok: false, error: "Já aplicada anteriormente" });
      continue;
    }
    let res: { ok: boolean; error?: string };
    try {
      res = await applyOne(userId, op, sel);
    } catch (e) {
      res = { ok: false, error: e instanceof Error ? e.message : "Erro inesperado" };
    }
    if (res.ok) {
      applied.add(op.id);
    } else {
      await releaseOperation(userId, proposalId, op.id);
    }
    results.push({ operationId: op.id, ok: res.ok, ...(res.error ? { error: res.error } : {}) });
  }
  return { results };
}
