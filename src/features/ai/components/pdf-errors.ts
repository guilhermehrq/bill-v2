export const MAX_PDF_BYTES = 4 * 1024 * 1024;

export const PDF_ERROR_MESSAGES: Record<string, string> = {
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
