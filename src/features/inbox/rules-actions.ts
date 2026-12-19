"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePluggyUser } from "@/features/bank-sync/actions";
import { deleteRule, listRules, saveRule, updateRule, type RuleRecord } from "./rules";
import { createDbRulesStore } from "./rules-store";
import { ruleIdSchema, saveRuleSchema, updateRuleSchema } from "./schemas";

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

async function guarded<S extends z.ZodTypeAny, T>(
  schema: S,
  input: unknown,
  fn: (userId: string, data: z.infer<S>) => Promise<Result<T>>,
  write = true,
): Promise<Result<T>> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos" };
  try {
    const r = await fn(auth.userId, parsed.data);
    if (r.ok && write) revalidatePath("/configuracoes/conexoes");
    return r;
  } catch {
    return { ok: false, error: "Não foi possível concluir a ação" };
  }
}

export async function saveRuleAction(
  input: unknown,
): Promise<Result<{ id: string; created: boolean }>> {
  return guarded(saveRuleSchema, input, (userId, p) => saveRule(userId, p, createDbRulesStore()));
}

export async function updateRuleAction(input: unknown): Promise<Result> {
  return guarded(updateRuleSchema, input, (userId, { id, ...patch }) =>
    updateRule(userId, id, patch, createDbRulesStore()),
  );
}

export async function deleteRuleAction(input: unknown): Promise<Result> {
  return guarded(ruleIdSchema, input, (userId, p) =>
    deleteRule(userId, p.id, createDbRulesStore()),
  );
}

export async function listRulesAction(): Promise<Result<RuleRecord[]>> {
  return guarded(
    z.undefined(),
    undefined,
    (userId) => listRules(userId, createDbRulesStore()),
    false,
  );
}
