import { z } from "zod";
import type { PluggyConfig } from "./config";

const BASE_URL = "https://api.pluggy.ai";
const TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

const itemSchema = z.object({
  id: z.string(),
  status: z.string(),
  consentExpiresAt: z.string().nullable().optional().default(null),
  connector: z.object({
    name: z.string(),
    imageUrl: z.string().nullable().optional().default(null),
  }),
});
const accountSchema = z.object({
  id: z.string(),
  type: z.enum(["BANK", "CREDIT"]),
  subtype: z.string().nullable().optional().default(null),
  name: z.string(),
  number: z.string().nullable().optional().default(null),
  marketingName: z.string().nullable().optional().default(null),
});
const transactionSchema = z.object({
  id: z.string(),
  description: z.string(),
  amount: z.number(),
  date: z.string(),
  type: z.enum(["DEBIT", "CREDIT"]),
  status: z.enum(["PENDING", "POSTED"]),
  providerId: z.string().nullable().optional(),
  category: z.string().nullable().optional().default(null),
  merchant: z.unknown().nullable().optional().default(null),
  creditCardMetadata: z
    .object({
      installmentNumber: z.number().nullable().optional(),
      totalInstallments: z.number().nullable().optional(),
      purchaseDate: z.string().nullable().optional(),
      totalAmount: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
});

export type PluggyItem = z.infer<typeof itemSchema>;
export type PluggyAccount = z.infer<typeof accountSchema>;
export type PluggyTransaction = z.infer<typeof transactionSchema>;

// A mensagem nunca carrega o corpo da resposta nem credenciais.
export class PluggyError extends Error {
  constructor(
    public readonly status: number,
    path: string,
  ) {
    super(`Pluggy respondeu ${status} em ${path}`);
    this.name = "PluggyError";
  }
}

export interface PluggyClient {
  getItem(itemId: string): Promise<PluggyItem>;
  listAccounts(itemId: string): Promise<PluggyAccount[]>;
  listTransactions(p: {
    accountId: string;
    dateFrom?: string;
    createdAtFrom?: string;
  }): Promise<PluggyTransaction[]>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createPluggyClient(cfg: PluggyConfig, fetchFn: typeof fetch = fetch): PluggyClient {
  let apiKey: string | null = null;

  async function raw(path: string, init: RequestInit): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const res = await fetchFn(`${BASE_URL}${path}`, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 429 && attempt < MAX_ATTEMPTS) {
        const wait = Number(res.headers.get("retry-after") ?? "1");
        await sleep(Number.isFinite(wait) ? Math.min(wait, 30) * 1000 : 1000);
        continue;
      }
      if (!res.ok) throw new PluggyError(res.status, path.split("?")[0] ?? path);
      return res;
    }
  }

  async function auth(): Promise<string> {
    if (apiKey) return apiKey;
    if (!cfg.clientId || !cfg.clientSecret) throw new PluggyError(401, "/auth");
    const res = await raw("/auth", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: cfg.clientId, clientSecret: cfg.clientSecret }),
    });
    const body = z.object({ apiKey: z.string() }).parse(await res.json());
    apiKey = body.apiKey;
    return apiKey;
  }

  async function get(path: string): Promise<unknown> {
    const key = await auth();
    const res = await raw(path, { headers: { "X-API-KEY": key } });
    return res.json();
  }

  return {
    async getItem(itemId) {
      return itemSchema.parse(await get(`/items/${encodeURIComponent(itemId)}`));
    },
    async listAccounts(itemId) {
      const body = z
        .object({ results: z.array(accountSchema) })
        .parse(await get(`/accounts?itemId=${encodeURIComponent(itemId)}`));
      return body.results;
    },
    async listTransactions({ accountId, dateFrom, createdAtFrom }) {
      const out: PluggyTransaction[] = [];
      let cursor: string | null = null;
      do {
        const qs = new URLSearchParams({ accountId });
        if (dateFrom) qs.set("dateFrom", dateFrom);
        if (createdAtFrom) qs.set("createdAtFrom", createdAtFrom);
        // `next` vem como query string pronta ("?accountId=…&after=<cursor>"); o endpoint só aceita `after`.
        if (cursor) qs.set("after", cursor);
        const page = z
          .object({
            results: z.array(transactionSchema),
            next: z.string().nullable().optional(),
          })
          .parse(await get(`/v2/transactions?${qs}`));
        out.push(...page.results);
        cursor = page.next ? new URLSearchParams(page.next).get("after") : null;
      } while (cursor);
      return out;
    },
  };
}
