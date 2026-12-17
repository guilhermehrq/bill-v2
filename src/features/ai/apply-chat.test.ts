import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalItem } from "./domains/types";

const U = "11111111-1111-4111-8111-111111111111";

const loadProposal = vi.fn();
const reserve = vi.fn();
const release = vi.fn();
const domainApply = vi.fn();

vi.mock("./proposals", () => ({
  loadProposal: (...a: unknown[]) => loadProposal(...a),
  reserveOperation: (...a: unknown[]) => reserve(...a),
  releaseOperation: (...a: unknown[]) => release(...a),
  isExpired: (p: { expiresAt: Date; status: string }) =>
    p.status !== "pending" || p.expiresAt.getTime() <= Date.now(),
  appliedOperationIds: (p: { applied?: string[] }) => new Set(p.applied ?? []),
}));
vi.mock("./domains/registry", () => ({
  getDomain: () => ({ apply: (...a: unknown[]) => domainApply(...a) }),
}));

import { applyChatProposal } from "./apply-chat";

const item = (id: string, risk: "normal" | "alert" = "normal"): ProposalItem => ({
  id,
  domain: "invoice",
  action: "update",
  title: "t",
  lines: [],
  reason: "r",
  risk,
  riskLabel: risk === "alert" ? "Fatura paga" : null,
  op: {},
  before: null,
});

const proposal = (items: ProposalItem[], over: Record<string, unknown> = {}) => ({
  id: "p1",
  status: "pending",
  expiresAt: new Date(Date.now() + 3_600_000),
  payload: { kind: "chat", title: "x", items, notes: [], footer: null, ...over },
});

describe("applyChatProposal", () => {
  beforeEach(() => {
    for (const m of [loadProposal, reserve, release, domainApply]) m.mockReset();
    reserve.mockResolvedValue(true);
    domainApply.mockResolvedValue({ ok: true });
  });

  it("aplica só o item selecionado", async () => {
    loadProposal.mockResolvedValue(proposal([item("a"), item("b")]));
    const r = await applyChatProposal(U, "p1", [{ itemId: "a", confirmRisk: false }]);
    expect(r.results).toEqual([{ itemId: "a", ok: true }]);
    expect(domainApply).toHaveBeenCalledTimes(1);
  });

  it("item alert sem confirmRisk não chama o domínio", async () => {
    loadProposal.mockResolvedValue(proposal([item("a", "alert")]));
    const r = await applyChatProposal(U, "p1", [{ itemId: "a", confirmRisk: false }]);
    expect(r.results[0]).toMatchObject({ itemId: "a", ok: false });
    expect(r.results[0]?.error).toMatch(/confirmação/);
    expect(domainApply).not.toHaveBeenCalled();
  });

  it("o mesmo item aplicado duas vezes só chama o domínio uma vez", async () => {
    loadProposal.mockResolvedValue(proposal([item("a")]));
    reserve.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const sel = { itemId: "a", confirmRisk: false };
    const r = await applyChatProposal(U, "p1", [sel, sel]);
    expect(domainApply).toHaveBeenCalledTimes(1);
    expect(r.results[1]).toEqual({ itemId: "a", ok: false, error: "Já aplicada anteriormente" });
  });

  it("falha no domínio libera a reserva", async () => {
    loadProposal.mockResolvedValue(proposal([item("a")]));
    domainApply.mockResolvedValue({ ok: false, error: "mudou" });
    const r = await applyChatProposal(U, "p1", [{ itemId: "a", confirmRisk: false }]);
    expect(r.results[0]).toEqual({ itemId: "a", ok: false, error: "mudou" });
    expect(release).toHaveBeenCalledWith(U, "p1", "a");
  });

  it("item que já consta como aplicado não é aplicado de novo", async () => {
    loadProposal.mockResolvedValue(proposal([item("a")], { applied: ["a"] }));
    const r = await applyChatProposal(U, "p1", [{ itemId: "a", confirmRisk: false }]);
    expect(r.results[0]?.error).toBe("Já aplicada anteriormente");
    expect(domainApply).not.toHaveBeenCalled();
  });

  it("item que não existe na proposta é recusado", async () => {
    loadProposal.mockResolvedValue(proposal([item("a")]));
    const r = await applyChatProposal(U, "p1", [{ itemId: "zzz", confirmRisk: false }]);
    expect(r.results[0]).toMatchObject({ itemId: "zzz", ok: false });
  });

  it("proposta de outro usuário ou inexistente", async () => {
    loadProposal.mockResolvedValue(null);
    expect(await applyChatProposal(U, "p1", [])).toEqual({
      results: [],
      error: "Proposta não encontrada",
    });
  });

  it("proposta expirada ou recusada", async () => {
    loadProposal.mockResolvedValue({ ...proposal([item("a")]), status: "rejected" });
    const r = await applyChatProposal(U, "p1", [{ itemId: "a", confirmRisk: false }]);
    expect(r).toEqual({ results: [], error: "Proposta expirada ou recusada" });
    expect(domainApply).not.toHaveBeenCalled();
  });

  it("proposta que não é do chat é recusada", async () => {
    loadProposal.mockResolvedValue({
      ...proposal([]),
      payload: { operations: [] },
    });
    const r = await applyChatProposal(U, "p1", []);
    expect(r.error).toBe("Proposta não encontrada");
  });
});
