import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { aiProposals } from "@/db/schema";
import type { ChatProposalPayload } from "./domains/types";
import type { ProposalPayload } from "./schemas";

const TTL_MS = 24 * 3_600_000;

export type StoredPayload = (ProposalPayload & { applied?: string[] }) | ChatProposalPayload;

export async function saveProposal(
  userId: string,
  kind: "invoice-pdf" | "chat",
  payload: ProposalPayload | ChatProposalPayload,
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

/**
 * Reserva a operação de forma atômica: só uma requisição consegue (impede aplicar
 * duas vezes em requisições simultâneas). Devolve false se já estava reservada.
 */
export async function reserveOperation(
  userId: string,
  id: string,
  operationId: string,
): Promise<boolean> {
  const rows = await db
    .update(aiProposals)
    .set({
      payload: sql`jsonb_set(${aiProposals.payload}, '{applied}', coalesce(${aiProposals.payload}->'applied', '[]'::jsonb) || to_jsonb(${operationId}::text))`,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(aiProposals.id, id),
        eq(aiProposals.userId, userId),
        sql`NOT jsonb_exists(coalesce(${aiProposals.payload}->'applied', '[]'::jsonb), ${operationId})`,
      ),
    )
    .returning({ id: aiProposals.id });
  return rows.length > 0;
}

/** Desfaz a reserva quando a aplicação falhou, para permitir nova tentativa. */
export async function releaseOperation(
  userId: string,
  id: string,
  operationId: string,
): Promise<void> {
  await db
    .update(aiProposals)
    .set({
      payload: sql`jsonb_set(${aiProposals.payload}, '{applied}', coalesce((select jsonb_agg(e) from jsonb_array_elements(coalesce(${aiProposals.payload}->'applied', '[]'::jsonb)) e where e <> to_jsonb(${operationId}::text)), '[]'::jsonb))`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(aiProposals.id, id), eq(aiProposals.userId, userId)));
}

/** Recusa a proposta (só se ainda pendente); depois disso ela não pode ser aplicada. */
export async function rejectProposal(userId: string, id: string): Promise<boolean> {
  const rows = await db
    .update(aiProposals)
    .set({ status: "rejected", updatedAt: sql`now()` })
    .where(
      and(
        eq(aiProposals.id, id),
        eq(aiProposals.userId, userId),
        eq(aiProposals.status, "pending"),
      ),
    )
    .returning({ id: aiProposals.id });
  return rows.length > 0;
}
