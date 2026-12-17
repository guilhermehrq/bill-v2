"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { applyOperations, type OpResult, type Selection } from "./apply";
import { applyChatProposal, type ChatItemResult, type ChatSelection } from "./apply-chat";
import { rejectProposal } from "./proposals";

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

async function sessionUserId(): Promise<string | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

const proposalIdSchema = z.string().uuid();
const selectionsSchema = z
  .array(z.object({ itemId: z.string().max(100), confirmRisk: z.boolean() }))
  .max(60);

export async function applyChatProposalAction(
  proposalId: string,
  selections: ChatSelection[],
): Promise<{ ok: true; results: ChatItemResult[] } | { ok: false; error: string }> {
  const userId = await sessionUserId();
  if (!userId) return { ok: false, error: "Não autenticado" };
  if (
    !proposalIdSchema.safeParse(proposalId).success ||
    !selectionsSchema.safeParse(selections).success
  ) {
    return { ok: false, error: "Pedido inválido" };
  }

  const { results, error } = await applyChatProposal(userId, proposalId, selections);
  if (error) return { ok: false, error };

  revalidatePath("/cartoes");
  revalidatePath("/extrato");
  return { ok: true, results };
}

export async function rejectChatProposalAction(
  proposalId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const userId = await sessionUserId();
  if (!userId) return { ok: false, error: "Não autenticado" };
  if (!proposalIdSchema.safeParse(proposalId).success)
    return { ok: false, error: "Pedido inválido" };
  const done = await rejectProposal(userId, proposalId);
  return done ? { ok: true } : { ok: false, error: "Proposta não está mais pendente" };
}
