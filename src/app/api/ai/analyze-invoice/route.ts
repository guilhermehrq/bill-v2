import { NextResponse } from "next/server";
import { z } from "zod";
import { analyzeInvoicePdf } from "@/features/ai/analyze-invoice";
import { getAiConfig } from "@/features/ai/config";
import { consumeQuota } from "@/features/ai/usage";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 120;

// Vercel limita o corpo a ~4,5 MB; ficamos abaixo disso.
const MAX_BYTES = 4 * 1024 * 1024;

const idsSchema = z.object({ cardId: z.string().uuid(), invoiceId: z.string().uuid() });

export async function POST(request: Request): Promise<NextResponse> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ code: "unauthorized" }, { status: 401 });

  const cfg = getAiConfig();
  if (!cfg.enabled) return NextResponse.json({ code: "disabled" }, { status: 503 });
  if (!cfg.billingEnabled) {
    return NextResponse.json(
      {
        code: "billing_off",
        message:
          "Ative o faturamento do Gemini (GEMINI_BILLING_ENABLED) antes de enviar PDFs reais.",
      },
      { status: 403 },
    );
  }

  const form = await request.formData();
  const file = form.get("file");
  const ids = idsSchema.safeParse({ cardId: form.get("cardId"), invoiceId: form.get("invoiceId") });
  if (!(file instanceof File) || !ids.success) {
    return NextResponse.json({ code: "bad_request" }, { status: 400 });
  }
  if (file.type !== "application/pdf") {
    return NextResponse.json(
      { code: "not_pdf", message: "Envie um arquivo PDF." },
      { status: 415 },
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { code: "too_large", message: "O PDF passa de 4 MB." },
      { status: 413 },
    );
  }

  const quota = await consumeQuota(user.id, "pdf", cfg.dailyPdfLimit);
  if (!quota.ok) {
    return NextResponse.json(
      { code: "quota", message: `Limite diário de ${quota.limit} análises atingido.` },
      { status: 429 },
    );
  }

  const result = await analyzeInvoicePdf({
    userId: user.id,
    cardId: ids.data.cardId,
    invoiceId: ids.data.invoiceId,
    pdf: new Uint8Array(await file.arrayBuffer()),
  });
  if (!result.ok) {
    return NextResponse.json({ code: result.code, message: result.message }, { status: 422 });
  }
  return NextResponse.json({ proposalId: result.proposalId, summary: result.summary });
}
