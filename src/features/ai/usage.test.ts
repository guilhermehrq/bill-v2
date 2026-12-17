import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { upserted: [] as { count: number }[], current: [] as { count: number }[] };

vi.mock("@/db", () => ({
  db: {
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({ returning: async () => state.upserted }),
      }),
    }),
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => state.current }) }),
    }),
  },
}));

import { consumeQuota, quotaDay } from "./usage";

describe("quotaDay", () => {
  it("usa o dia civil de São Paulo", () => {
    expect(quotaDay(new Date("2026-12-07T02:30:00Z"))).toBe("2026-12-06");
    expect(quotaDay(new Date("2026-12-07T03:00:00Z"))).toBe("2026-12-07");
  });
});

describe("consumeQuota", () => {
  beforeEach(() => {
    state.upserted = [];
    state.current = [];
  });

  it("ok quando o upsert devolve linha", async () => {
    state.upserted = [{ count: 3 }];
    expect(await consumeQuota("u1", "pdf", 20)).toEqual({ ok: true, used: 3 });
  });

  it("recusa com a contagem atual quando o limite foi atingido", async () => {
    state.current = [{ count: 20 }];
    expect(await consumeQuota("u1", "pdf", 20)).toEqual({ ok: false, used: 20, limit: 20 });
  });
});
