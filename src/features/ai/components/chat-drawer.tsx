"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { FormCardOption } from "@/features/cards/queries";
import { ApprovalList } from "./approval-list";
import { AttachPdf, type PdfAnalysis } from "./attach-pdf";
import { ChatMessages } from "./chat-messages";
import { trimHistory } from "./chat-history";
import type { Decision, Settled } from "./proposal-card";

const MAX_CHARS = 4000;

const CHAT_ERRORS: Record<string, string> = {
  unauthorized: "Sua sessão expirou. Entre novamente.",
  disabled: "A IA não está configurada neste ambiente.",
  billing_off: "Ative o faturamento do Gemini antes de usar o chat.",
  bad_request: "Mensagem inválida ou longa demais.",
  too_large: "Mensagem inválida ou longa demais.",
  quota: "Limite diário de mensagens atingido.",
};

function errorText(error: Error): string {
  try {
    const code = (JSON.parse(error.message) as { code?: string }).code;
    if (code && CHAT_ERRORS[code]) return CHAT_ERRORS[code]!;
  } catch {
    // corpo que não é JSON: cai na mensagem genérica
  }
  return "Não foi possível responder agora.";
}

function decisionText(d: Decision): string {
  if (d.kind === "rejected") return "❌ Recusei a proposta.";
  const total = d.applied + d.failed;
  if (d.failed === 0) return `✅ Apliquei ${d.applied} de ${total} itens.`;
  return `⚠️ Apliquei ${d.applied} de ${total}; falhou: ${d.errors.join("; ")}.`;
}

type Props = {
  aiEnabled: boolean;
  billingEnabled: boolean;
  cards: FormCardOption[];
  categoryOptions: { id: string; name: string }[];
};

// A rota aceita no máximo 30 mensagens: manda só o fim da conversa.
const transport = new DefaultChatTransport({
  api: "/api/ai/chat",
  prepareSendMessagesRequest: ({ id, messages, trigger, messageId, body }) => ({
    body: { ...body, id, trigger, messageId, messages: trimHistory(messages) },
  }),
});

export function ChatDrawer({ aiEnabled, billingEnabled, cards, categoryOptions }: Props) {
  const router = useRouter();
  const { messages, status, error, sendMessage, stop } = useChat({ transport });
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [showAttach, setShowAttach] = useState(false);
  const [pdfResults, setPdfResults] = useState<PdfAnalysis[]>([]);
  const [settled, setSettled] = useState<Record<string, Settled>>({});

  if (!aiEnabled) return null;

  const busy = status === "submitted" || status === "streaming";
  const canSend = billingEnabled && !busy && text.trim().length > 0;

  function submit() {
    if (!canSend) return;
    void sendMessage({ text: text.trim() });
    setText("");
  }

  function onDecision(d: Decision) {
    void sendMessage({ text: decisionText(d), metadata: { kind: "decision" } });
    router.refresh();
  }

  return (
    <>
      <Button
        className="fixed right-4 bottom-20 z-40 shadow-lg lg:bottom-4"
        onClick={() => setOpen(true)}
      >
        Assistente
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>Assistente</SheetTitle>
            <SheetDescription>
              Pergunte sobre suas finanças. Ajustes aparecem aqui para você aprovar.
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-3 overflow-y-auto px-4">
            {!billingEnabled && (
              <Alert>
                <AlertDescription>
                  Modo de teste: não envie dados reais. O envio fica desabilitado até o faturamento
                  do Gemini ser ativado.
                </AlertDescription>
              </Alert>
            )}
            <ChatMessages
              messages={messages}
              status={status}
              onDecision={onDecision}
              settled={settled}
              onSettled={(id, s) => setSettled((prev) => ({ ...prev, [id]: s }))}
            />
            {pdfResults.map((r) => (
              <div key={r.proposalId} className="space-y-2">
                <p className="text-sm font-medium">Conferência do PDF</p>
                <ApprovalList
                  summary={r.summary}
                  proposalId={r.proposalId}
                  categoryOptions={categoryOptions}
                  onApplied={() => router.refresh()}
                />
              </div>
            ))}
            {error && <p className="text-destructive text-sm">{errorText(error)}</p>}
          </div>

          <div className="space-y-2 border-t p-4">
            {showAttach && (
              <AttachPdf
                cards={cards}
                disabled={!billingEnabled}
                onSummary={(a) => {
                  setPdfResults((prev) => [...prev, a]);
                  setShowAttach(false);
                }}
              />
            )}
            <textarea
              aria-label="Mensagem para o assistente"
              className="w-full rounded border p-2 text-sm"
              rows={2}
              maxLength={MAX_CHARS}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={submit} disabled={!canSend}>
                Enviar
              </Button>
              {busy && (
                <Button size="sm" variant="outline" onClick={() => stop()}>
                  Parar
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => setShowAttach((v) => !v)}
              >
                Anexar PDF
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
