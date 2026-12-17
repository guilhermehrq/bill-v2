import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const applyOperations = vi.fn();
const revalidatePath = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: () => getUser() } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
vi.mock("./apply", () => ({ applyOperations: (...a: unknown[]) => applyOperations(...a) }));

import { applyProposalAction } from "./actions";

describe("applyProposalAction", () => {
  beforeEach(() => {
    for (const m of [getUser, applyOperations, revalidatePath]) m.mockReset();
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
