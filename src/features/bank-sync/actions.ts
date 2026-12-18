"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { isPluggyUser } from "./config";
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
