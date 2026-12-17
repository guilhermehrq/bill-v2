import { format } from "@/lib/money";
import { applyOne } from "../apply";
import { buildStoredOperations } from "../build-operations";
import { describeChange } from "../describe-operation";
import type { Operation, StoredOperation } from "../schemas";
import type { DomainHandler, ProposalItem } from "./types";

const TITLE: Record<StoredOperation["type"], string> = {
  delete: "Apagar",
  update: "Alterar",
  create: "Criar",
};

function toItem(op: StoredOperation): ProposalItem {
  return {
    id: op.id,
    domain: "invoice",
    action: op.type,
    title: TITLE[op.type],
    lines: [describeChange(op)],
    reason: op.reason,
    risk: op.risk,
    riskLabel: op.riskLabel,
    op,
    before: op.before,
  };
}

/** Domínio "fatura do cartão": ctx = { cardId, invoiceId }. */
export const invoiceDomain: DomainHandler<Operation> = {
  id: "invoice",

  async build(userId, ctx, operations) {
    const built = await buildStoredOperations({
      userId,
      cardId: String(ctx.cardId),
      invoiceId: String(ctx.invoiceId),
      operations,
    });
    if (!built.ok) return { items: [], notes: [built.message], footer: null };
    const delta = built.operations.reduce((acc, op) => acc + op.effectCents, 0);
    return {
      items: built.operations.map(toItem),
      notes: built.notes,
      footer: `Fatura vai de ${format(built.invoice.totalCents)} para ${format(built.invoice.totalCents + delta)}`,
    };
  },

  apply(userId, item, confirmRisk) {
    return applyOne(userId, item.op as StoredOperation, { operationId: item.id, confirmRisk });
  },
};
