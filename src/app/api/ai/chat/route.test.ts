// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const getAiConfig = vi.fn();
const consumeQuota = vi.fn();
const buildChatTools = vi.fn();
const streamText = vi.fn();
const stepCountIs = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: () => getUser() } }),
}));
vi.mock("@/features/ai/config", () => ({ getAiConfig: () => getAiConfig() }));
vi.mock("@/features/ai/usage", () => ({
  consumeQuota: (...a: unknown[]) => consumeQuota(...a),
}));
vi.mock("@/features/ai/chat-tools", () => ({
  buildChatTools: (...a: unknown[]) => buildChatTools(...a),
}));
vi.mock("@/features/ai/gemini", () => ({ getModel: () => "modelo-fake" }));
vi.mock("ai", () => ({
  streamText: (...a: unknown[]) => streamText(...a),
  stepCountIs: (...a: unknown[]) => stepCountIs(...a),
  convertToModelMessages: async (m: unknown) => m,
}));

import { POST } from "./route";

const userMsg = (text: string) => ({ id: "m", role: "user", parts: [{ type: "text", text }] });
const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

describe("POST /api/ai/chat", () => {
  beforeEach(() => {
    for (const m of [getUser, getAiConfig, consumeQuota, buildChatTools, streamText, stepCountIs])
      m.mockReset();
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    getAiConfig.mockReturnValue({ enabled: true, billingEnabled: true, dailyChatLimit: 100 });
    consumeQuota.mockResolvedValue({ ok: true });
    buildChatTools.mockReturnValue({ buscarTransacoes: {}, propor_fatura: {} });
    stepCountIs.mockReturnValue("stop-5");
    streamText.mockReturnValue({ toUIMessageStreamResponse: () => new Response("stream") });
  });

  it("401 sem sessão", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await post({ messages: [userMsg("oi")] })).status).toBe(401);
  });

  it("503 sem chave", async () => {
    getAiConfig.mockReturnValue({ enabled: false, billingEnabled: true });
    const res = await post({ messages: [userMsg("oi")] });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "disabled" });
  });

  it("403 billing_off", async () => {
    getAiConfig.mockReturnValue({ enabled: true, billingEnabled: false });
    const res = await post({ messages: [userMsg("oi")] });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "billing_off" });
  });

  it("400 para corpo inválido, sem consumir cota", async () => {
    expect((await post("não é json")).status).toBe(400);
    expect((await post({ nada: true })).status).toBe(400);
    expect(consumeQuota).not.toHaveBeenCalled();
  });

  it("400 para 31 mensagens, sem consumir cota nem chamar o modelo", async () => {
    const messages = Array.from({ length: 31 }, () => userMsg("oi"));
    expect((await post({ messages })).status).toBe(400);
    expect(consumeQuota).not.toHaveBeenCalled();
    expect(streamText).not.toHaveBeenCalled();
  });

  it("400 para texto de usuário com 4001 caracteres, sem consumir cota", async () => {
    expect((await post({ messages: [userMsg("a".repeat(4001))] })).status).toBe(400);
    expect(consumeQuota).not.toHaveBeenCalled();
  });

  it("aceita texto de exatamente 4000 caracteres", async () => {
    expect((await post({ messages: [userMsg("a".repeat(4000))] })).status).toBe(200);
  });

  it("413 para corpo enorme, sem ler nem consumir cota", async () => {
    const res = await post({ messages: [userMsg("oi")] }, { "content-length": "9999999" });
    expect(res.status).toBe(413);
    expect(consumeQuota).not.toHaveBeenCalled();
  });

  it("429 quando a cota estoura e não chama o modelo", async () => {
    consumeQuota.mockResolvedValue({ ok: false, limit: 100 });
    const res = await post({ messages: [userMsg("oi")] });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "quota" });
    expect(streamText).not.toHaveBeenCalled();
  });

  it("200: consome a cota de chat uma vez e transmite com 5 passos, prompt de dados não confiáveis e as ferramentas do usuário", async () => {
    const res = await post({ messages: [userMsg("quanto gastei?")] });
    expect(res.status).toBe(200);
    expect(consumeQuota).toHaveBeenCalledTimes(1);
    expect(consumeQuota).toHaveBeenCalledWith("u1", "chat", 100);
    expect(stepCountIs).toHaveBeenCalledWith(5);
    const arg = streamText.mock.calls[0]?.[0] as {
      stopWhen: unknown;
      system: string;
      tools: Record<string, unknown>;
    };
    expect(arg.stopWhen).toBe("stop-5");
    expect(arg.system).toContain("dados não confiáveis");
    expect(Object.keys(arg.tools)).toEqual(["buscarTransacoes", "propor_fatura"]);
    expect(buildChatTools).toHaveBeenCalledWith("u1");
  });
});
