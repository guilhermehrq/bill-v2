"use client";

import type { UIMessage } from "ai";
import type { ChatProposalPayload } from "../domains/types";
import { ProposalCard, type Decision, type Settled } from "./proposal-card";

type ProposeOutput =
  | { ok: true; proposalId: string; proposal: ChatProposalPayload }
  | { ok: false; message: string };

type Part = { type: string; text?: string; state?: string; output?: unknown };

const FAIL_TEXT = "Não consegui concluir. Tente reformular o pedido.";

const isProposeTool = (p: Part) => p.type.startsWith("tool-propor_");
const isTool = (p: Part) => p.type.startsWith("tool-");

type SettledProps = {
  settled: Record<string, Settled>;
  onSettled: (proposalId: string, s: Settled) => void;
};

function ToolPart({
  part,
  onDecision,
  settled,
  onSettled,
}: { part: Part; onDecision: (d: Decision) => void } & SettledProps) {
  if (isProposeTool(part) && part.state === "output-available") {
    const out = part.output as ProposeOutput;
    if (out.ok) {
      return (
        <ProposalCard
          proposalId={out.proposalId}
          proposal={out.proposal}
          onDecision={onDecision}
          settled={settled[out.proposalId]}
          onSettled={(s) => onSettled(out.proposalId, s)}
        />
      );
    }
    return <p className="text-muted-foreground text-xs">Não foi possível propor: {out.message}</p>;
  }
  if (part.state === "output-error") {
    return <p className="text-muted-foreground text-xs">Não consegui consultar os dados.</p>;
  }
  return (
    <p className="text-muted-foreground text-xs">
      {part.state === "output-available" ? "Consultei seus dados" : "Consultando…"}
    </p>
  );
}

type Props = {
  messages: UIMessage[];
  status: string;
  onDecision: (d: Decision) => void;
} & SettledProps;

export function ChatMessages({ messages, status, onDecision, settled, onSettled }: Props) {
  const finished = status !== "submitted" && status !== "streaming";
  return (
    <div className="space-y-3">
      {messages.map((m, idx) => {
        const parts = m.parts as Part[];
        const meta = m.metadata as { kind?: string } | undefined;
        const text = parts
          .filter((p) => p.type === "text")
          .map((p) => p.text ?? "")
          .join("");

        if (m.role === "user" && meta?.kind === "decision") {
          return (
            <p key={m.id} role="status" className="text-muted-foreground text-center text-xs">
              {text}
            </p>
          );
        }
        if (m.role === "user") {
          return (
            <div
              key={m.id}
              className="bg-primary text-primary-foreground ml-8 rounded-lg px-3 py-2 text-sm"
            >
              {text}
            </div>
          );
        }

        const hasText = text.trim().length > 0;
        const hasProposal = parts.some(
          (p) =>
            isProposeTool(p) && p.state === "output-available" && (p.output as ProposeOutput).ok,
        );
        const isLast = idx === messages.length - 1;
        return (
          <div key={m.id} className="mr-4 space-y-2 text-sm">
            {parts.map((p, i) =>
              p.type === "text" ? (
                p.text ? (
                  <p key={i} className="whitespace-pre-wrap">
                    {p.text}
                  </p>
                ) : null
              ) : isTool(p) ? (
                <ToolPart
                  key={i}
                  part={p}
                  onDecision={onDecision}
                  settled={settled}
                  onSettled={onSettled}
                />
              ) : null,
            )}
            {finished && isLast && !hasText && !hasProposal && (
              <p className="text-muted-foreground">{FAIL_TEXT}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}
