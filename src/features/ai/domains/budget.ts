import { z } from "zod";
import { copyBudgetsFromMonthAction, upsertBudgetAction } from "@/features/budgets/actions";
import { listFormCategoryOptions } from "@/features/transactions/queries";
import { format } from "@/lib/money";
import { countBudgets, loadBudgetAmount } from "../planning-queries";
import type { DomainHandler, ProposalItem } from "./types";

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/, "Mês inválido (use AAAA-MM-01)");
const evidence = { reason: z.string(), evidence: z.string() };

export const budgetOperationSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("set"),
    categoryId: z.string().uuid(),
    month,
    amountCents: z.number().int().positive(),
    ...evidence,
  }),
  z.object({
    id: z.string(),
    type: z.literal("copy"),
    fromMonth: month,
    toMonth: month,
    ...evidence,
  }),
]);
export type BudgetOperation = z.infer<typeof budgetOperationSchema>;

const label = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;

/** Domínio "orçamento": definir o orçado de uma categoria num mês e copiar de um mês para outro. ctx = {}. */
export const budgetDomain: DomainHandler<BudgetOperation> = {
  id: "budget",

  async build(userId, _ctx, operations) {
    const options = await listFormCategoryOptions(userId);
    const categories = new Map(
      options.map((c) => [
        c.id,
        { type: c.type, name: c.parentName ? `${c.parentName} › ${c.name}` : c.name },
      ]),
    );
    const items: ProposalItem[] = [];
    const notes: string[] = [];

    for (const [index, op] of operations.entries()) {
      const id = `item-${index + 1}`;
      const base = {
        id,
        domain: "budget" as const,
        reason: op.reason,
        risk: "normal" as const,
        riskLabel: null,
      };

      if (op.type === "set") {
        const cat = categories.get(op.categoryId);
        if (!cat || cat.type !== "expense") {
          notes.push(`Operação ${op.id} descartada: categoria de despesa não encontrada.`);
          continue;
        }
        const current = await loadBudgetAmount(userId, op.categoryId, op.month);
        items.push({
          ...base,
          action: current === null ? "create" : "update",
          title: "Definir orçamento",
          lines: [
            `${cat.name} · ${label(op.month)}: ${current === null ? "sem orçamento" : `orçado ${format(current)}`} → ${format(op.amountCents)}`,
          ],
          op,
          before: { amountCents: current },
        });
        continue;
      }

      if (op.fromMonth === op.toMonth) {
        notes.push(`Operação ${op.id} descartada: o mês de origem e o de destino são o mesmo.`);
        continue;
      }
      const fromCount = await countBudgets(userId, op.fromMonth);
      if (fromCount === 0) {
        notes.push(`Operação ${op.id} descartada: não há orçamentos em ${label(op.fromMonth)}.`);
        continue;
      }
      items.push({
        ...base,
        action: "create",
        title: "Copiar orçamentos",
        lines: [
          `Copiar os orçamentos de ${label(op.fromMonth)} para ${label(op.toMonth)} (${fromCount} na origem; os que já existem em ${label(op.toMonth)} ficam como estão)`,
        ],
        op,
        before: { fromCount },
      });
    }

    // Definições antes das cópias: a cópia não sobrescreve o que já foi definido no destino.
    const isCopy = (i: ProposalItem) => (i.title === "Copiar orçamentos" ? 1 : 0);
    items.sort((a, c) => isCopy(a) - isCopy(c));
    return { items, notes, footer: null };
  },

  async apply(userId, item) {
    const op = item.op as BudgetOperation;
    if (op.type === "set") {
      const current = await loadBudgetAmount(userId, op.categoryId, op.month);
      if (current !== (item.before as { amountCents: number | null } | null)?.amountCents) {
        return { ok: false, error: "O orçamento mudou desde a análise" };
      }
      const r = await upsertBudgetAction({
        categoryId: op.categoryId,
        month: op.month,
        amountCents: op.amountCents,
      });
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }
    const fromCount = await countBudgets(userId, op.fromMonth);
    // Pode ter ganhado orçamentos (set da mesma proposta); perder algum invalida o cartão.
    if (fromCount < ((item.before as { fromCount: number } | null)?.fromCount ?? Infinity)) {
      return { ok: false, error: "Os orçamentos de origem mudaram desde a análise" };
    }
    const r = await copyBudgetsFromMonthAction({ fromMonth: op.fromMonth, toMonth: op.toMonth });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },
};
