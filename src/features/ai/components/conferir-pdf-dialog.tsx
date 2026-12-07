"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AnalysisSummary } from "../analyze-invoice";
import { ApprovalList } from "./approval-list";

const MAX_BYTES = 4 * 1024 * 1024;

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized: "Sua sessão expirou. Entre novamente.",
  disabled: "A IA não está configurada neste ambiente.",
  billing_off: "Ative o faturamento do Gemini antes de enviar PDFs reais.",
  not_pdf: "Envie um arquivo PDF.",
  too_large: "O PDF passa de 4 MB.",
  quota: "Limite diário de análises atingido. Tente amanhã.",
  mismatch_total:
    "Não consegui ler o PDF com segurança (a soma das linhas não bate com o total). Nada foi proposto.",
  no_lines: "Não encontrei lançamentos no PDF.",
  wrong_invoice: "Este PDF é de outra fatura (o vencimento não confere).",
  invoice_not_found: "Fatura não encontrada.",
  ai_error: "A IA falhou ao processar o PDF. Tente de novo.",
};

type Props = {
  cardId: string;
  invoiceId: string;
  aiEnabled: boolean;
  billingEnabled: boolean;
  categoryOptions?: { id: string; name: string }[];
};

type Analysis = { proposalId: string; summary: AnalysisSummary };

export function ConferirPdfDialog({
  cardId,
  invoiceId,
  aiEnabled,
  billingEnabled,
  categoryOptions = [],
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);

  if (!aiEnabled) return null;

  function pick(f: File | null) {
    setError(null);
    if (f && f.type !== "application/pdf") {
      setFile(null);
      setError(ERROR_MESSAGES.not_pdf!);
      return;
    }
    if (f && f.size > MAX_BYTES) {
      setFile(null);
      setError(ERROR_MESSAGES.too_large!);
      return;
    }
    setFile(f);
  }

  async function send() {
    if (!file || sending || !billingEnabled) return;
    setSending(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("cardId", cardId);
      form.set("invoiceId", invoiceId);
      const res = await fetch("/api/ai/analyze-invoice", { method: "POST", body: form });
      const body = (await res.json()) as Partial<Analysis> & { code?: string; message?: string };
      if (!res.ok) {
        setError(ERROR_MESSAGES[body.code ?? ""] ?? body.message ?? "Erro ao analisar o PDF.");
        return;
      }
      setAnalysis({ proposalId: body.proposalId!, summary: body.summary! });
    } catch {
      setError("Não foi possível enviar o PDF. Verifique a conexão.");
    } finally {
      setSending(false);
    }
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setFile(null);
      setError(null);
      setAnalysis(null);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Conferir com o PDF
      </Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Conferir fatura com o PDF</DialogTitle>
            <DialogDescription>
              A IA compara o PDF do banco com a fatura e sugere ajustes. Nada é alterado sem a sua
              aprovação.
            </DialogDescription>
          </DialogHeader>

          {!billingEnabled && (
            <Alert>
              <AlertDescription>
                Modo de teste: não envie faturas reais. O envio fica desabilitado até o faturamento
                do Gemini ser ativado.
              </AlertDescription>
            </Alert>
          )}

          {analysis ? (
            <ApprovalList
              summary={analysis.summary}
              proposalId={analysis.proposalId}
              categoryOptions={categoryOptions}
              onApplied={() => router.refresh()}
            />
          ) : (
            <div className="space-y-3">
              <input
                type="file"
                accept="application/pdf"
                aria-label="Arquivo PDF da fatura"
                onChange={(e) => pick(e.target.files?.[0] ?? null)}
                disabled={sending}
              />
              {error && <p className="text-destructive text-sm">{error}</p>}
              <Button onClick={send} disabled={!file || sending || !billingEnabled}>
                {sending ? "Analisando…" : "Analisar PDF"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
