import { z } from "zod";
import { contributeGoalAction } from "@/features/goals/actions";
import { format } from "@/lib/money";
import { loadGoal } from "../planning-queries";
import type { DomainHandler, ProposalItem } from "./types";

export const goalOperationSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("contribute"),
    goalId: z.string().uuid(),
    amountCents: z.number().int().positive(),
    reason: z.string(),
    evidence: z.string(),
  }),
]);
export type GoalOperation = z.infer<typeof goalOperationSchema>;

/** Domínio "meta": aporte manual em meta sem conta vinculada. ctx = {}. */
export const goalDomain: DomainHandler<GoalOperation> = {
  id: "goal",

  async build(userId, _ctx, operations) {
    const items: ProposalItem[] = [];
    const notes: string[] = [];
    for (const [index, op] of operations.entries()) {
      const goal = await loadGoal(userId, op.goalId);
      if (!goal) {
        notes.push(`Operação ${op.id} descartada: meta não encontrada.`);
        continue;
      }
      if (goal.accountId) {
        notes.push(
          `Operação ${op.id} descartada: a meta "${goal.name}" está vinculada a uma conta e o progresso vem do saldo.`,
        );
        continue;
      }
      if (goal.archived) {
        notes.push(`Operação ${op.id} descartada: a meta "${goal.name}" está arquivada.`);
        continue;
      }
      items.push({
        id: `item-${index + 1}`,
        domain: "goal",
        action: "update",
        title: "Aporte em meta",
        lines: [
          `${goal.name}: ${format(goal.currentCents)} → ${format(goal.currentCents + op.amountCents)} (alvo ${format(goal.targetCents)})`,
        ],
        reason: op.reason,
        risk: "normal",
        riskLabel: null,
        op,
        before: { currentCents: goal.currentCents },
      });
    }
    return { items, notes, footer: null };
  },

  async apply(userId, item) {
    const op = item.op as GoalOperation;
    const goal = await loadGoal(userId, op.goalId);
    if (!goal) return { ok: false, error: "Meta não encontrada" };
    if (goal.accountId || goal.archived) {
      return { ok: false, error: "Esta meta não aceita aporte manual" };
    }
    if (goal.currentCents !== (item.before as { currentCents: number } | null)?.currentCents) {
      return { ok: false, error: "A meta mudou desde a análise" };
    }
    const r = await contributeGoalAction({ goalId: op.goalId, amountCents: op.amountCents });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },
};
