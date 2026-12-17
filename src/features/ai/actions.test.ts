import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const applyOperations = vi.fn();
const revalidatePath = vi.fn();
const applyChat = vi.fn();
const rejectProposal = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: () => getUser() } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("./apply", () => ({ applyOperations: (...a: unknown[]) => applyOperations(...a) }));
vi.mock("./apply-chat", () => ({ applyChatProposal: (...a: unknown[]) => applyChat(...a) }));
vi.mock("./proposals", () => ({ rejectProposal: (...a: unknown[]) => rejectProposal(...a) }));

import { applyChatProposalAction, applyProposalAction, rejectChatProposalAction } from "./actions";

const PID = "99999999-9999-4999-8999-999999999999";
const ITEM = { itemId: "a", confirmRisk: false };

describe("applyProposalAction", () => {
  beforeEach(() => {
    for (const m of [getUser, applyOperations, revalidatePath, applyChat, rejectProposal])
      m.mockReset();
  });

  it("sem sessão devolve ok:false e não aplica", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const r = await applyProposalAction("p1", []);
    expect(r.ok).toBe(false);
    expect(applyOperations).not.toHaveBeenCalled();
  });

  it("com sessão usa o userId da sessão e revalida as telas", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    applyOperations.mockResolvedValue({ results: [{ operationId: "o1", ok: true }] });
    const r = await applyProposalAction("p1", [{ operationId: "o1", confirmRisk: false }]);
    expect(r).toEqual({ ok: true, results: [{ operationId: "o1", ok: true }] });
    expect(applyOperations.mock.calls[0]?.[0]).toBe("u1");
    expect(revalidatePath).toHaveBeenCalledWith("/cartoes");
    expect(revalidatePath).toHaveBeenCalledWith("/extrato");
  });

  it("repassa o erro da proposta (expirada, de outro usuário)", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    applyOperations.mockResolvedValue({ results: [], error: "Proposta expirada" });
    const r = await applyProposalAction("p1", []);
    expect(r).toEqual({ ok: false, error: "Proposta expirada" });
  });
});

describe("ações do chat", () => {
  beforeEach(() => {
    for (const m of [getUser, applyOperations, revalidatePath, applyChat, rejectProposal])
      m.mockReset();
  });

  it("applyChatProposalAction sem sessão devolve ok:false e não aplica", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await applyChatProposalAction(PID, [])).ok).toBe(false);
    expect(applyChat).not.toHaveBeenCalled();
  });

  it("applyChatProposalAction usa o userId da sessão e revalida", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    applyChat.mockResolvedValue({ results: [{ itemId: "a", ok: true }] });
    const r = await applyChatProposalAction(PID, [ITEM]);
    expect(r).toEqual({ ok: true, results: [{ itemId: "a", ok: true }] });
    expect(applyChat.mock.calls[0]?.[0]).toBe("u1");
    expect(revalidatePath).toHaveBeenCalledWith("/cartoes");
    expect(revalidatePath).toHaveBeenCalledWith("/extrato");
  });

  it("applyChatProposalAction repassa o erro da proposta", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    applyChat.mockResolvedValue({ results: [], error: "Proposta expirada ou recusada" });
    expect(await applyChatProposalAction(PID, [])).toEqual({
      ok: false,
      error: "Proposta expirada ou recusada",
    });
  });

  it("rejectChatProposalAction sem sessão não recusa nada", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await rejectChatProposalAction(PID)).ok).toBe(false);
    expect(rejectProposal).not.toHaveBeenCalled();
  });

  it("rejectChatProposalAction chama rejectProposal com o userId da sessão", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    rejectProposal.mockResolvedValue(true);
    expect(await rejectChatProposalAction(PID)).toEqual({ ok: true });
    expect(rejectProposal).toHaveBeenCalledWith("u1", PID);
  });

  it("rejectChatProposalAction avisa quando não havia proposta pendente", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    rejectProposal.mockResolvedValue(false);
    const r = await rejectChatProposalAction(PID);
    expect(r.ok).toBe(false);
  });

  it("applyChatProposalAction recusa proposalId que não é uuid sem tocar no banco", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    expect((await applyChatProposalAction("p1", [ITEM])).ok).toBe(false);
    expect(applyChat).not.toHaveBeenCalled();
  });

  it("applyChatProposalAction recusa seleção malformada", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    const bad = [{ itemId: 5, confirmRisk: "sim" }] as never;
    expect((await applyChatProposalAction(PID, bad)).ok).toBe(false);
    expect(applyChat).not.toHaveBeenCalled();
  });

  it("rejectChatProposalAction recusa proposalId que não é uuid", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    expect((await rejectChatProposalAction("p1")).ok).toBe(false);
    expect(rejectProposal).not.toHaveBeenCalled();
  });
});
