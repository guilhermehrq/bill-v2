// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const getAiConfig = vi.fn();
const consumeQuota = vi.fn();
const analyze = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: () => getUser() } }),
}));
vi.mock("@/features/ai/config", () => ({ getAiConfig: () => getAiConfig() }));
vi.mock("@/features/ai/usage", () => ({
  consumeQuota: (...a: unknown[]) => consumeQuota(...a),
}));
vi.mock("@/features/ai/analyze-invoice", () => ({
  analyzeInvoicePdf: (...a: unknown[]) => analyze(...a),
}));

import { POST } from "./route";

const UUID = "11111111-1111-4111-8111-111111111111";

function req(opts: { file?: File | null; cardId?: string; invoiceId?: string } = {}) {
  const form = new FormData();
  const file =
    opts.file === undefined
      ? new File([new Uint8Array([37, 80, 68, 70])], "f.pdf", { type: "application/pdf" })
      : opts.file;
  if (file) form.set("file", file);
  form.set("cardId", opts.cardId ?? UUID);
  form.set("invoiceId", opts.invoiceId ?? UUID);
  return new Request("http://x/api/ai/analyze-invoice", { method: "POST", body: form });
}

describe("POST /api/ai/analyze-invoice", () => {
  beforeEach(() => {
    for (const m of [getUser, getAiConfig, consumeQuota, analyze]) m.mockReset();
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    getAiConfig.mockReturnValue({ enabled: true, billingEnabled: true, dailyPdfLimit: 20 });
    consumeQuota.mockResolvedValue({ ok: true, used: 1 });
    analyze.mockResolvedValue({
      ok: true,
      proposalId: "p1",
      summary: { operations: [], notes: [] },
    });
  });

  it("401 sem sessão", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(req())).status).toBe(401);
  });

  it("503 sem chave", async () => {
    getAiConfig.mockReturnValue({ enabled: false, billingEnabled: true, dailyPdfLimit: 20 });
    const res = await POST(req());
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "disabled" });
  });

  it("403 com billing desligado", async () => {
    getAiConfig.mockReturnValue({ enabled: true, billingEnabled: false, dailyPdfLimit: 20 });
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "billing_off" });
  });

  it("415 quando não é PDF, sem consumir cota", async () => {
    const res = await POST(req({ file: new File(["x"], "f.txt", { type: "text/plain" }) }));
    expect(res.status).toBe(415);
    expect(consumeQuota).not.toHaveBeenCalled();
  });

  it("413 acima de 4 MB, sem consumir cota", async () => {
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "f.pdf", {
      type: "application/pdf",
    });
    const res = await POST(req({ file: big }));
    expect(res.status).toBe(413);
    expect(consumeQuota).not.toHaveBeenCalled();
  });

  it("429 quando a cota estourou", async () => {
    consumeQuota.mockResolvedValue({ ok: false, used: 20, limit: 20 });
    const res = await POST(req());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: "quota" });
    expect(analyze).not.toHaveBeenCalled();
  });

  it("422 com o code da análise quando falha", async () => {
    analyze.mockResolvedValue({ ok: false, code: "mismatch_total", message: "m" });
    const res = await POST(req());
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "mismatch_total" });
  });

  it("200 com proposalId e summary", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ proposalId: "p1" });
    expect(analyze.mock.calls[0]?.[0]).toMatchObject({
      userId: "u1",
      cardId: UUID,
      invoiceId: UUID,
    });
  });
});
