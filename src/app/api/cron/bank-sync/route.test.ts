import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const syncAll = vi.fn();
vi.mock("@/features/bank-sync/run", () => ({ runSyncAll: (...a: unknown[]) => syncAll(...a) }));

import { GET } from "./route";

const req = (auth?: string) =>
  new Request("http://x/api/cron/bank-sync", { headers: auth ? { authorization: auth } : {} });

describe("GET /api/cron/bank-sync", () => {
  beforeEach(() => {
    syncAll.mockReset().mockResolvedValue([{ status: "ok" }]);
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("503 sem CRON_SECRET", async () => {
    expect((await GET(req())).status).toBe(503);
  });
  it("401 com segredo errado", async () => {
    process.env.CRON_SECRET = "s";
    expect((await GET(req("Bearer x"))).status).toBe(401);
    expect(syncAll).not.toHaveBeenCalled();
  });
  it("200 com segredo certo, chamando a sincronização uma vez", async () => {
    process.env.CRON_SECRET = "s";
    const res = await GET(req("Bearer s"));
    expect(res.status).toBe(200);
    expect(syncAll).toHaveBeenCalledTimes(1);
  });
});
