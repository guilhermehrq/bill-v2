"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { applyChatProposalAction, rejectChatProposalAction } from "../actions";
import type { ChatItemResult } from "../apply-chat";
import type { ChatProposalPayload } from "../domains/types";

export type Decision = {
  kind: "approved" | "rejected";
  applied: number;
  failed: number;
  errors: string[];
};

export type Settled = { kind: "approved"; results: ChatItemResult[] } | { kind: "rejected" };

type Props = {
  proposalId: string;
  proposal: ChatProposalPayload;
  onDecision: (d: Decision) => void;
  /** Decisão guardada fora do cartão: sobrevive a fechar e reabrir a gaveta. */
  settled?: Settled;
  onSettled?: (s: Settled) => void;
};

const UNKNOWN_ERROR = "Não foi possível concluir. Tente de novo.";

type RowState = { selected: boolean; confirmed: boolean };

type Phase =
  | { name: "open" }
  | { name: "busy" }
  | { name: "approved"; results: ChatItemResult[] }
  | { name: "rejected" };

export function ProposalCard({ proposalId, proposal, onDecision, settled, onSettled }: Props) {
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(
      proposal.items.map((i) => [
        i.id,
        { selected: i.risk === "normal" && i.action !== "delete", confirmed: false },
      ]),
    ),
  );
  const [phase, setPhase] = useState<Phase>(() =>
    settled?.kind === "approved"
      ? { name: "approved", results: settled.results }
      : settled?.kind === "rejected"
        ? { name: "rejected" }
        : { name: "open" },
  );
  const [error, setError] = useState<string | null>(null);

  const effective = proposal.items.filter((i) => {
    const r = rows[i.id];
    return r?.selected && (i.risk === "normal" || r.confirmed);
  });
  const locked = phase.name !== "open";

  function patch(id: string, p: Partial<RowState>) {
    setRows((prev) => ({ ...prev, [id]: { ...prev[id]!, ...p } }));
  }

  async function approve() {
    if (locked || effective.length === 0) return;
    setPhase({ name: "busy" });
    setError(null);
    let res: Awaited<ReturnType<typeof applyChatProposalAction>>;
    try {
      res = await applyChatProposalAction(
        proposalId,
        effective.map((i) => ({ itemId: i.id, confirmRisk: i.risk === "alert" })),
      );
    } catch {
      setError(UNKNOWN_ERROR);
      setPhase({ name: "open" });
      return;
    }
    if (!res.ok) {
      setError(res.error);
      setPhase({ name: "open" });
      return;
    }
    const failed = res.results.filter((r) => !r.ok);
    setPhase({ name: "approved", results: res.results });
    onSettled?.({ kind: "approved", results: res.results });
    onDecision({
      kind: "approved",
      applied: res.results.length - failed.length,
      failed: failed.length,
      errors: failed.map((r) => r.error ?? "Falhou"),
    });
  }

  async function reject() {
    if (locked) return;
    setPhase({ name: "busy" });
    setError(null);
    let res: Awaited<ReturnType<typeof rejectChatProposalAction>>;
    try {
      res = await rejectChatProposalAction(proposalId);
    } catch {
      setError(UNKNOWN_ERROR);
      setPhase({ name: "open" });
      return;
    }
    if (!res.ok) {
      setError(res.error);
      setPhase({ name: "open" });
      return;
    }
    setPhase({ name: "rejected" });
    onSettled?.({ kind: "rejected" });
    onDecision({ kind: "rejected", applied: 0, failed: 0, errors: [] });
  }

  const resultOf = (id: string) =>
    phase.name === "approved" ? phase.results.find((r) => r.itemId === id) : undefined;

  return (
    <div className="bg-card space-y-3 rounded-lg border p-3 text-sm">
      <p className="font-medium">{proposal.title}</p>
      {proposal.notes.length > 0 && (
        <ul className="text-muted-foreground list-disc pl-5 text-xs">
          {proposal.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      <div className="space-y-2">
        {proposal.items.map((i) => {
          const r = rows[i.id]!;
          const res = resultOf(i.id);
          return (
            <div key={i.id} className="space-y-1 rounded border p-2">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  aria-label={`Selecionar ${i.id}`}
                  checked={r.selected && (i.risk === "normal" || r.confirmed)}
                  disabled={locked || (i.risk === "alert" && !r.confirmed)}
                  onChange={(e) => patch(i.id, { selected: e.target.checked })}
                />
                <span>
                  <span className="font-medium">{i.title}</span>
                  {i.risk === "alert" && i.riskLabel && (
                    <span className="bg-destructive/10 text-destructive ml-2 rounded px-1.5 text-xs">
                      {i.riskLabel}
                    </span>
                  )}
                </span>
              </label>
              {i.lines.map((l) => (
                <p key={l} className="pl-6">
                  {l}
                </p>
              ))}
              <p className="text-muted-foreground pl-6 text-xs">{i.reason}</p>
              {i.risk === "alert" && !locked && (
                <label className="flex items-center gap-2 pl-6 text-xs">
                  <input
                    type="checkbox"
                    aria-label={`Confirmar risco ${i.id}`}
                    checked={r.confirmed}
                    onChange={(e) => patch(i.id, { confirmed: e.target.checked })}
                  />
                  Sei que isto já está fechado ou pago
                </label>
              )}
              {res && (
                <p className={res.ok ? "pl-6 text-green-700" : "text-destructive pl-6"}>
                  {res.ok ? "Aplicado" : res.error}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {proposal.footer && <p className="border-t pt-2">{proposal.footer}</p>}
      {error && <p className="text-destructive">{error}</p>}

      {phase.name === "rejected" && <p className="text-muted-foreground">Recusada</p>}
      {phase.name !== "approved" && phase.name !== "rejected" && (
        <div className="flex gap-2">
          <Button onClick={approve} disabled={locked || effective.length === 0}>
            {`Aprovar (${effective.length})`}
          </Button>
          <Button variant="outline" onClick={reject} disabled={locked}>
            Recusar
          </Button>
        </div>
      )}
    </div>
  );
}
