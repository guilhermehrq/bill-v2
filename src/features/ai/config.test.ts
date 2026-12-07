import { describe, expect, it } from "vitest";
import { getAiConfig } from "./config";

describe("getAiConfig", () => {
  it("fica desligado sem GEMINI_API_KEY", () => {
    const cfg = getAiConfig({});
    expect(cfg.enabled).toBe(false);
    expect(cfg.apiKey).toBeUndefined();
  });

  it("liga com a chave e usa os padrões", () => {
    const cfg = getAiConfig({ GEMINI_API_KEY: "k" });
    expect(cfg.enabled).toBe(true);
    expect(cfg.model).toBe("gemini-2.5-flash");
    expect(cfg.dailyPdfLimit).toBe(20);
    expect(cfg.dailyChatLimit).toBe(100);
    expect(cfg.billingEnabled).toBe(false);
  });

  it("billingEnabled só é true para o texto exato 'true'", () => {
    expect(getAiConfig({ GEMINI_BILLING_ENABLED: "true" }).billingEnabled).toBe(true);
    expect(getAiConfig({ GEMINI_BILLING_ENABLED: "1" }).billingEnabled).toBe(false);
    expect(getAiConfig({ GEMINI_BILLING_ENABLED: "TRUE" }).billingEnabled).toBe(false);
  });

  it("respeita os limites do ambiente e ignora valores inválidos", () => {
    expect(getAiConfig({ AI_DAILY_PDF_LIMIT: "5" }).dailyPdfLimit).toBe(5);
    expect(getAiConfig({ AI_DAILY_PDF_LIMIT: "abc" }).dailyPdfLimit).toBe(20);
    expect(getAiConfig({ AI_DAILY_PDF_LIMIT: "0" }).dailyPdfLimit).toBe(20);
    expect(getAiConfig({ AI_DAILY_CHAT_LIMIT: "-3" }).dailyChatLimit).toBe(100);
  });

  it("usa GEMINI_MODEL quando informado", () => {
    expect(getAiConfig({ GEMINI_MODEL: "gemini-x" }).model).toBe("gemini-x");
  });
});
