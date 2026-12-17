import { convertToModelMessages, stepCountIs, streamText, type UIMessage } from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { buildChatTools } from "@/features/ai/chat-tools";
import { CHAT_SYSTEM_PROMPT } from "@/features/ai/chat-prompt";
import { getAiConfig } from "@/features/ai/config";
import { getModel } from "@/features/ai/gemini";
import { consumeQuota } from "@/features/ai/usage";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_MESSAGES = 30;
const MAX_TEXT_CHARS = 4000;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_STEPS = 5;

// Só user/assistant: o cliente nunca injeta mensagens de sistema.
const bodySchema = z.object({
  messages: z
    .array(
      z
        .object({
          role: z.enum(["user", "assistant"]),
          parts: z.array(z.object({ type: z.string() }).passthrough()),
        })
        .passthrough(),
    )
    .min(1)
    .max(MAX_MESSAGES),
});

function tooLongUserText(messages: z.infer<typeof bodySchema>["messages"]): boolean {
  return messages.some(
    (m) =>
      m.role === "user" &&
      m.parts.some(
        (p) => p.type === "text" && typeof p.text === "string" && p.text.length > MAX_TEXT_CHARS,
      ),
  );
}

export async function POST(request: Request): Promise<Response> {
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
        message: "Ative o faturamento do Gemini (GEMINI_BILLING_ENABLED) antes de usar o chat.",
      },
      { status: 403 },
    );
  }

  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return NextResponse.json({ code: "too_large" }, { status: 413 });
  }
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json({ code: "bad_request" }, { status: 400 });
  }
  const body = bodySchema.safeParse(json);
  if (!body.success || tooLongUserText(body.data.messages)) {
    return NextResponse.json({ code: "bad_request" }, { status: 400 });
  }

  const quota = await consumeQuota(user.id, "chat", cfg.dailyChatLimit);
  if (!quota.ok) {
    return NextResponse.json(
      { code: "quota", message: `Limite diário de ${quota.limit} mensagens atingido.` },
      { status: 429 },
    );
  }

  const result = streamText({
    model: getModel(),
    system: CHAT_SYSTEM_PROMPT,
    messages: await convertToModelMessages(body.data.messages as unknown as UIMessage[]),
    tools: buildChatTools(user.id),
    stopWhen: stepCountIs(MAX_STEPS),
  });
  return result.toUIMessageStreamResponse();
}
