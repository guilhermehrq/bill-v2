"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import {
  addConnection,
  confirmRenewal,
  listPluggyAccounts,
  renewConnection,
  saveMapping,
  type ConnDeps,
} from "./connections";
import { createDbConnectionsRepo } from "./connections-repo";
import { getPluggyConfig, isPluggyUser } from "./config";
import { createPluggyClient } from "./pluggy-client";
import {
  addConnectionSchema,
  confirmRenewalSchema,
  connectionIdSchema,
  renewSchema,
  saveMappingSchema,
} from "./schemas";
import { runSyncAll } from "./run";
import type { SyncSummary } from "./sync";

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

// Retorna o userId da sessão se for o usuário habilitado para a integração.
export async function requirePluggyUser(): Promise<
  { ok: true; userId: string } | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Não autenticado" };
  if (!isPluggyUser(user.id)) return { ok: false, error: "Integração indisponível" };
  return { ok: true, userId: user.id };
}

// "Buscar agora": mesma leitura do cron, só das conexões do usuário da sessão.
export async function runSyncNowAction(): Promise<ActionResult<SyncSummary[]>> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  try {
    const data = await runSyncAll(auth.userId);
    revalidatePath("/importar");
    revalidatePath("/configuracoes/conexoes");
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Não foi possível sincronizar agora" };
  }
}

// ── Conexões e mapeamento (Task 7) ───────────────────────────────────────────

async function pluggyDeps(): Promise<ConnDeps> {
  return { client: createPluggyClient(getPluggyConfig()), repo: createDbConnectionsRepo() };
}

export async function addConnectionAction(
  input: unknown,
): Promise<ActionResult<{ connectionId: string }>> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = addConnectionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Informe o itemId do Meu Pluggy." };
  const r = await addConnection(auth.userId, parsed.data.itemId, await pluggyDeps());
  if (r.ok) revalidatePath("/configuracoes/conexoes");
  return r;
}

export async function listPluggyAccountsAction(
  connectionId: unknown,
): Promise<ActionResult<{ id: string; type: "BANK" | "CREDIT"; label: string }[]>> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = connectionIdSchema.safeParse(connectionId);
  if (!parsed.success) return { ok: false, error: "Conexão inválida." };
  return listPluggyAccounts(auth.userId, parsed.data, await pluggyDeps());
}

export async function saveMappingAction(input: unknown): Promise<ActionResult> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = saveMappingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos (confira a data de corte)." };
  const r = await saveMapping(auth.userId, parsed.data, await pluggyDeps());
  if (r.ok) revalidatePath("/configuracoes/conexoes");
  return r;
}

export async function renewConnectionAction(input: unknown) {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = renewSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Dados inválidos." };
  return renewConnection(auth.userId, parsed.data, await pluggyDeps());
}

export async function confirmRenewalAction(input: unknown): Promise<ActionResult> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = confirmRenewalSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const r = await confirmRenewal(auth.userId, parsed.data, await pluggyDeps());
  if (r.ok) revalidatePath("/configuracoes/conexoes");
  return r;
}
