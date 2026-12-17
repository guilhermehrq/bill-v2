"use client";

import { useState } from "react";
import { listInvoicesAction } from "@/features/cards/invoice-actions";
import type { InvoiceNavItem } from "@/features/cards/invoice-queries";
import type { FormCardOption } from "@/features/cards/queries";
import { Button } from "@/components/ui/button";
import type { AnalysisSummary } from "../analyze-invoice";
import { MAX_PDF_BYTES, PDF_ERROR_MESSAGES } from "./pdf-errors";

export type PdfAnalysis = { proposalId: string; summary: AnalysisSummary };

type Props = {
  cards: FormCardOption[];
  onSummary: (a: PdfAnalysis) => void;
  disabled?: boolean;
};

export function AttachPdf({ cards, onSummary, disabled = false }: Props) {
  const [cardId, setCardId] = useState("");
  const [invoices, setInvoices] = useState<InvoiceNavItem[]>([]);
  const [invoiceId, setInvoiceId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pickCard(id: string) {
    setCardId(id);
    setInvoiceId("");
    setInvoices([]);
    if (!id) return;
    const res = await listInvoicesAction(id);
    if (res.ok) setInvoices(res.data);
  }

  function pickFile(f: File | null) {
    setError(null);
    if (f && f.type !== "application/pdf") {
      setFile(null);
      setError(PDF_ERROR_MESSAGES.not_pdf!);
      return;
    }
    if (f && f.size > MAX_PDF_BYTES) {
      setFile(null);
      setError(PDF_ERROR_MESSAGES.too_large!);
      return;
    }
    setFile(f);
  }

  async function send() {
    if (!file || !cardId || !invoiceId || sending || disabled) return;
    setSending(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("cardId", cardId);
      form.set("invoiceId", invoiceId);
      const res = await fetch("/api/ai/analyze-invoice", { method: "POST", body: form });
      const body = (await res.json()) as Partial<PdfAnalysis> & { code?: string; message?: string };
      if (!res.ok) {
        setError(PDF_ERROR_MESSAGES[body.code ?? ""] ?? body.message ?? "Erro ao analisar o PDF.");
        return;
      }
      onSummary({ proposalId: body.proposalId!, summary: body.summary! });
      setFile(null);
    } catch {
      setError("Não foi possível enviar o PDF. Verifique a conexão.");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-2 rounded border p-2 text-sm">
      <select
        aria-label="Cartão"
        className="w-full rounded border px-2 py-1"
        value={cardId}
        onChange={(e) => void pickCard(e.target.value)}
        disabled={sending}
      >
        <option value="">Escolha o cartão</option>
        {cards.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <select
        aria-label="Fatura"
        className="w-full rounded border px-2 py-1"
        value={invoiceId}
        onChange={(e) => setInvoiceId(e.target.value)}
        disabled={sending || invoices.length === 0}
      >
        <option value="">Escolha a fatura</option>
        {invoices.map((i) => (
          <option key={i.id} value={i.id}>
            {i.referenceMonth.slice(0, 7)}
          </option>
        ))}
      </select>
      <input
        type="file"
        accept="application/pdf"
        aria-label="Arquivo PDF da fatura"
        onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
        disabled={sending}
      />
      {error && <p className="text-destructive">{error}</p>}
      <Button
        size="sm"
        onClick={send}
        disabled={!file || !cardId || !invoiceId || sending || disabled}
      >
        {sending ? "Analisando…" : "Analisar PDF"}
      </Button>
    </div>
  );
}
