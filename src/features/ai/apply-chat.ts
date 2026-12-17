import { getDomain } from "./domains/registry";
import {
  appliedOperationIds,
  isExpired,
  loadProposal,
  releaseOperation,
  reserveOperation,
} from "./proposals";

export type ChatSelection = { itemId: string; confirmRisk: boolean };
export type ChatItemResult = { itemId: string; ok: boolean; error?: string };

/** Aplica só o que o usuário aprovou, revalidando cada item no domínio dele. */
export async function applyChatProposal(
  userId: string,
  proposalId: string,
  selections: ChatSelection[],
): Promise<{ results: ChatItemResult[]; error?: string }> {
  const proposal = await loadProposal(userId, proposalId);
  if (!proposal || !("kind" in proposal.payload) || proposal.payload.kind !== "chat") {
    return { results: [], error: "Proposta não encontrada" };
  }
  if (isExpired(proposal)) return { results: [], error: "Proposta expirada ou recusada" };

  const payload = proposal.payload;
  const items = new Map(payload.items.map((i) => [i.id, i]));
  const applied = appliedOperationIds(payload);

  const results: ChatItemResult[] = [];
  for (const sel of selections) {
    const item = items.get(sel.itemId);
    if (!item) {
      results.push({ itemId: sel.itemId, ok: false, error: "Item não existe na proposta" });
      continue;
    }
    if (applied.has(item.id)) {
      results.push({ itemId: item.id, ok: false, error: "Já aplicada anteriormente" });
      continue;
    }
    if (item.risk === "alert" && !sel.confirmRisk) {
      results.push({
        itemId: item.id,
        ok: false,
        error: `${item.riskLabel ?? "Item de risco"}: confirmação necessária`,
      });
      continue;
    }
    // Reserva atômica: duas requisições simultâneas não aplicam o mesmo item.
    if (!(await reserveOperation(userId, proposalId, item.id))) {
      results.push({ itemId: item.id, ok: false, error: "Já aplicada anteriormente" });
      continue;
    }
    let res: { ok: boolean; error?: string };
    try {
      res = await getDomain(item.domain).apply(userId, item, sel.confirmRisk);
    } catch (e) {
      res = { ok: false, error: e instanceof Error ? e.message : "Erro inesperado" };
    }
    if (res.ok) applied.add(item.id);
    else await releaseOperation(userId, proposalId, item.id);
    results.push({ itemId: item.id, ok: res.ok, ...(res.error ? { error: res.error } : {}) });
  }
  return { results };
}
