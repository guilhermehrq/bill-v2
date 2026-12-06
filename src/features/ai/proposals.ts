import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import type { ProposalPayload } from "./schemas";

const TTL_MS = 24 * 3_600_000;

type StoredPayload = ProposalPayload & { applied?: string[] };

export async function saveProposal(
  userId: string,
  kind: "invoice-pdf",
  payload: ProposalPayload,
): Promise<{ id: string; expiresAt: Date }> {
  const expiresAt = new Date(Date.now() + TTL_MS);
  const rows = await db
    .insert(aiProposals)
    .values({ userId, kind, payload, status: "pending", expiresAt })
    .returning({ id: aiProposals.id, expiresAt: aiProposals.expiresAt });
  const row = rows[0];
  if (!row) throw new Error("Não foi possível salvar a proposta");
  return row;
}

export async function loadProposal(
  userId: string,
  id: string,
): Promise<{ id: string; status: string; expiresAt: Date; payload: StoredPayload } | null> {
  const rows = await db
    .select()
    .from(aiProposals)
    .where(and(eq(aiProposals.id, id), eq(aiProposals.userId, userId)))
    .limit(1);
  const row = rows[0];
  if (!row || row.userId !== userId) return null;
  return {
    id: row.id,
    status: row.status,
    expiresAt: row.expiresAt,
    payload: row.payload as StoredPayload,
  };
}

export function isExpired(p: { expiresAt: Date; status: string }, now: Date = new Date()): boolean {
  return p.status !== "pending" || p.expiresAt.getTime() <= now.getTime();
}

export function appliedOperationIds(payload: StoredPayload): Set<string> {
  return new Set(payload.applied ?? []);
}

/** Registra a operação como aplicada (atômico, no próprio jsonb). */
export async function markOperationApplied(
  userId: string,
  id: string,
  operationId: string,
): Promise<void> {
  await db
    .update(aiProposals)
    .set({
      payload: sql`jsonb_set(${aiProposals.payload}, '{applied}', coalesce(${aiProposals.payload}->'applied', '[]'::jsonb) || to_jsonb(${operationId}::text))`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(aiProposals.id, id), eq(aiProposals.userId, userId)));
}
