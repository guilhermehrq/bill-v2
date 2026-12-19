import { describe, expect, it, vi } from "vitest";
import { createPluggyClient, PluggyError } from "./pluggy-client";

const cfg = {
  enabled: true,
  clientId: "cid",
  clientSecret: "super-secret",
  allowedUserId: null,
};

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

const tx = (id: string) => ({
  id,
  description: "X",
  amount: 10,
  date: "2026-12-10T00:00:00.000Z",
  type: "DEBIT",
  status: "POSTED",
  category: null,
  merchant: null,
  extra: "ignorado",
});

describe("createPluggyClient", () => {
  it("autentica uma vez para várias chamadas", async () => {
    const fetchFn = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith("/auth")) return json({ apiKey: "KEY" });
      if (u.includes("/accounts")) return json({ results: [] });
      return json({
        id: "i1",
        status: "UPDATED",
        consentExpiresAt: null,
        connector: { name: "N", imageUrl: null },
      });
    });
    const client = createPluggyClient(cfg, fetchFn as unknown as typeof fetch);
    await client.getItem("i1");
    await client.listAccounts("i1");
    const auths = fetchFn.mock.calls.filter((c) => String(c[0]).endsWith("/auth"));
    expect(auths).toHaveLength(1);
  });

  it("segue o cursor, junta as páginas e usa /v2/transactions com os filtros", async () => {
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.endsWith("/auth")) return json({ apiKey: "KEY" });
      urls.push(u);
      return u.includes("after=c2")
        ? json({ results: [tx("b")], next: null })
        : json({ results: [tx("a")], next: "?accountId=acc&dateFrom=2026-11-01&after=c2" });
    });
    const client = createPluggyClient(cfg, fetchFn as unknown as typeof fetch);
    const out = await client.listTransactions({
      accountId: "acc",
      dateFrom: "2026-11-01",
      createdAtFrom: "2026-12-01",
    });
    expect(out.map((t) => t.id)).toEqual(["a", "b"]);
    expect(urls).toHaveLength(2);
    for (const u of urls) {
      expect(u).toContain("/v2/transactions");
      expect(u).not.toMatch(/pluggy\.ai\/transactions/);
      expect(u).toContain("dateFrom=2026-11-01");
      expect(u).toContain("createdAtFrom=2026-12-01");
      expect(u).toContain("accountId=acc");
      // O /v2/transactions real responde 400 INVALID_PARAMETERS se receber pageSize.
      expect(u).not.toContain("pageSize");
      expect(u).not.toContain("cursor=");
    }
  });

  it("tenta de novo em 429 com Retry-After 0", async () => {
    let n = 0;
    const fetchFn = vi.fn(async (url: string | URL) => {
      if (String(url).endsWith("/auth")) return json({ apiKey: "KEY" });
      n += 1;
      return n === 1
        ? new Response("slow down", { status: 429, headers: { "retry-after": "0" } })
        : json({ results: [], next: null });
    });
    const client = createPluggyClient(cfg, fetchFn as unknown as typeof fetch);
    await expect(client.listTransactions({ accountId: "a" })).resolves.toEqual([]);
    expect(n).toBe(2);
  });

  it("erro 401 vira PluggyError sem o segredo nem o corpo", async () => {
    const fetchFn = vi.fn(
      async () => new Response('{"message":"bad super-secret"}', { status: 401 }),
    );
    const client = createPluggyClient(cfg, fetchFn as unknown as typeof fetch);
    const err = await client.getItem("i").catch((e) => e);
    expect(err).toBeInstanceOf(PluggyError);
    expect(err.status).toBe(401);
    expect(err.message).not.toContain("super-secret");
    expect(err.message).not.toContain("bad");
  });
});
