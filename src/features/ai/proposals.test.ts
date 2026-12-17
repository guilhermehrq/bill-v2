import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProposalPayload } from "./schemas";

const payload: ProposalPayload = {
  cardId: "c",
  invoiceId: "i",
  statementTotalCents: 100,
  appTotalCents: 100,
  operations: [],
  notes: [],
};

const state = { rows: [] as unknown[], updates: 0 };

vi.mock("@/db", () => ({
  db: {
    insert: () => ({
      values: (v: { expiresAt: Date }) => ({
        returning: async () => [{ id: "p1", expiresAt: v.expiresAt }],
      }),
    }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => state.rows }) }) }),
    update: () => ({
      set: () => ({
        where: async () => {
          state.updates += 1;
        },
      }),
    }),
  },
}));

import {
  appliedOperationIds,
  isExpired,
  loadProposal,
  markOperationApplied,
  saveProposal,
} from "./proposals";

const HOUR = 3_600_000;

describe("isExpired", () => {
  const now = new Date("2026-12-06T12:00:00Z");

  it("vale enquanto pendente e dentro do prazo", () => {
    expect(isExpired({ expiresAt: new Date(now.getTime() + HOUR), status: "pending" }, now)).toBe(
      false,
    );
  });

  it("expira depois do prazo", () => {
    expect(isExpired({ expiresAt: new Date(now.getTime() - 1), status: "pending" }, now)).toBe(
      true,
    );
  });

  it("não vale quando não está pendente", () => {
    expect(isExpired({ expiresAt: new Date(now.getTime() + HOUR), status: "applied" }, now)).toBe(
      true,
    );
  });
});

describe("saveProposal", () => {
  it("expira em 24 horas", async () => {
    const before = Date.now();
    const r = await saveProposal("u1", "invoice-pdf", payload);
    expect(r.id).toBe("p1");
    const delta = r.expiresAt.getTime() - before;
    expect(delta).toBeGreaterThanOrEqual(24 * HOUR);
    expect(delta).toBeLessThan(24 * HOUR + 5000);
  });
});

describe("loadProposal", () => {
  beforeEach(() => {
    state.rows = [];
  });

  it("devolve a proposta do dono", async () => {
    state.rows = [{ id: "p1", userId: "u1", status: "pending", expiresAt: new Date(), payload }];
    const p = await loadProposal("u1", "p1");
    expect(p?.id).toBe("p1");
    expect((p?.payload as ProposalPayload).cardId).toBe("c");
  });

  it("devolve null quando é de outro usuário", async () => {
    state.rows = [{ id: "p1", userId: "u1", status: "pending", expiresAt: new Date(), payload }];
    expect(await loadProposal("u2", "p1")).toBeNull();
  });

  it("devolve null quando não existe", async () => {
    expect(await loadProposal("u1", "nada")).toBeNull();
  });
});

describe("appliedOperationIds / markOperationApplied", () => {
  it("lista os ids já aplicados", () => {
    expect(appliedOperationIds({ ...payload, applied: ["a", "b"] })).toEqual(new Set(["a", "b"]));
    expect(appliedOperationIds(payload).size).toBe(0);
  });

  it("grava a operação como aplicada", async () => {
    state.updates = 0;
    await markOperationApplied("u1", "p1", "op1");
    expect(state.updates).toBe(1);
  });
});
