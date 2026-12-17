import { listInvoicesForCard } from "@/features/cards/invoice-queries";
import { listFormCategoryOptions } from "@/features/transactions/queries";
import { format } from "@/lib/money";
import { applyOne } from "../apply";
import { buildStoredOperations } from "../build-operations";
import { describeChange, type DescribeNames } from "../describe-operation";
import type { Operation, StoredOperation } from "../schemas";
import type { DomainHandler, ProposalItem } from "./types";

const TITLE: Record<StoredOperation["type"], string> = {
  delete: "Apagar",
  update: "Alterar",
  create: "Criar",
};

function toItem(op: StoredOperation, names: DescribeNames): ProposalItem {
  return {
    id: op.id,
    domain: "invoice",
    action: op.type,
    title: TITLE[op.type],
    lines: [describeChange(op, names)],
    reason: op.reason,
    risk: op.risk,
    riskLabel: op.riskLabel,
    op,
    before: op.before,
  };
}

function categoryIdsOf(op: Operation): string[] {
  if (op.type === "create") return op.fields.categoryId ? [op.fields.categoryId] : [];
  if (op.type === "update")
    return (op.changes.categories ?? []).flatMap((c) => (c.categoryId ? [c.categoryId] : []));
  return [];
}

const monthLabel = (referenceMonth: string) =>
  `${referenceMonth.slice(5, 7)}/${referenceMonth.slice(0, 4)}`;

/** Domínio "fatura do cartão": ctx = { cardId, invoiceId }. */
export const invoiceDomain: DomainHandler<Operation> = {
  id: "invoice",

  async build(userId, ctx, operations) {
    const cardId = String(ctx.cardId);
    const options = await listFormCategoryOptions(userId);
    const categoryNames = new Map(
      options.map((c) => [c.id, c.parentName ? `${c.parentName} › ${c.name}` : c.name]),
    );

    const notes: string[] = [];
    const valid: Operation[] = [];
    operations.forEach((op, index) => {
      if (op.type === "create" && !op.fields.categoryId) {
        notes.push(`Operação ${op.id} descartada: falta a categoria. Pergunte ao usuário.`);
        return;
      }
      if (categoryIdsOf(op).some((id) => !categoryNames.has(id))) {
        notes.push(`Operação ${op.id} descartada: categoria desconhecida.`);
        return;
      }
      // Ids vêm do modelo e podem repetir; o item precisa de um id único para aprovar o certo.
      valid.push({ ...op, id: `item-${index + 1}` });
    });

    const built = await buildStoredOperations({
      userId,
      cardId,
      invoiceId: String(ctx.invoiceId),
      operations: valid,
    });
    if (!built.ok) return { items: [], notes: [...notes, built.message], footer: null };
    const invoices = await listInvoicesForCard(userId, cardId);
    const months = new Map(invoices.map((inv) => [inv.id, monthLabel(inv.referenceMonth)]));
    const names: DescribeNames = {
      category: (id) => categoryNames.get(id) ?? "categoria",
      invoice: (id) => months.get(id),
    };
    const delta = built.operations.reduce((acc, op) => acc + op.effectCents, 0);
    return {
      items: built.operations.map((op) => toItem(op, names)),
      // Devolve ao modelo os ids que ele mesmo usou, não os internos.
      notes: [
        ...notes,
        ...built.notes.map((n) =>
          n.replace(/item-(\d+)/g, (m, d) => operations[Number(d) - 1]?.id ?? m),
        ),
      ],
      footer: `Fatura vai de ${format(built.invoice.totalCents)} para ${format(built.invoice.totalCents + delta)}`,
    };
  },

  apply(userId, item, confirmRisk) {
    return applyOne(userId, item.op as StoredOperation, { operationId: item.id, confirmRisk });
  },
};
