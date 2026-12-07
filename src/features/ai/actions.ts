"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { applyOperations, type OpResult, type Selection } from "./apply";

export async function applyProposalAction(
  proposalId: string,
  selections: Selection[],
): Promise<{ ok: true; results: OpResult[] } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Não autenticado" };

  const { results, error } = await applyOperations(user.id, proposalId, selections);
  if (error) return { ok: false, error };

  revalidatePath("/cartoes");
  revalidatePath("/extrato");
  return { ok: true, results };
}
