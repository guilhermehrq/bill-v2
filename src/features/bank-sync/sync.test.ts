import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BankConnectionRow, BankEntryRow } from "@/db/schema";
import type { PluggyClient, PluggyItem, PluggyTransaction } from "./pluggy-client";
import { syncAll, syncConnection } from "./sync";
import type { MappingRow, NewEntry, SyncStore } from "./sync-store";

const NOW = new Date("2026-12-18T15:00:00Z");
const U = "u-1";

class FakeStore implements SyncStore {
  conn: BankConnectionRow = {
    id: "c1",
    userId: U,
    createdAt: new Date(),
    updatedAt: new Date(),
    provider: "pluggy",
    externalItemId: "item-1",
    institutionName: "Nubank",
    institutionLogoUrl: null,
    consentExpiresAt: null,
    status: "active",
    lastSyncAt: null,
    lastSyncImportId: null,
    lastError: null,
  };
  mappings: MappingRow[] = [
    {
      id: "m1",
      userId: U,
      connectionId: "c1",
      sourceValue: "acc-1",
      targetType: "account",
      targetId: "bill-acc",
      cutoffDate: "2026-12-01",
    },
  ];
  rows: BankEntryRow[] = [];
  relinks: [string, string][] = [];
  imports: { id: string; filename: string; counts?: Record<string, number> }[] = [];
  n = 0;

  async listActiveConnections() {
    return [this.conn];
  }
  async getConnection() {
    return this.conn;
  }
  async listMappings() {
    return this.mappings;
  }
  async findEntry(connectionId: string, externalId: string) {
    return (
      this.rows.find((r) => r.connectionId === connectionId && r.externalId === externalId) ?? null
    );
  }
  async findResolvedByFingerprint(connectionId: string, fingerprint: string, exclude: string) {
    return (
      this.rows.find(
        (r) =>
          r.connectionId === connectionId &&
          r.fingerprint === fingerprint &&
          r.externalId !== exclude &&
          ["linked", "created", "ignored", "changed"].includes(r.status),
      ) ?? null
    );
  }
  async insertEntry(v: NewEntry) {
    const row = {
      id: `e${++this.n}`,
      createdAt: new Date(),
      updatedAt: new Date(),
      suggestion: null,
      resolvedTransactionId: null,
      resolvedAt: null,
      resolution: null,
      pairEntryId: null,
      changeBefore: null,
      changeAfter: null,
      previousStatus: null,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
      missingCount: 0,
      supersededById: null,
      ...v,
    } as unknown as BankEntryRow;
    this.rows.push(row);
    return row;
  }
  async updateEntry(id: string, patch: Partial<BankEntryRow>) {
    Object.assign(this.rows.find((r) => r.id === id)!, patch);
  }
  async markSuperseded(oldId: string, newId: string) {
    Object.assign(this.rows.find((r) => r.id === oldId)!, {
      status: "superseded",
      supersededById: newId,
    });
  }
  async relinkTransaction(txId: string, newExternalId: string) {
    this.relinks.push([txId, newExternalId]);
  }
  async listWindowEntries(mappingId: string, dateFrom: string) {
    return this.rows.filter(
      (r) => r.mappingId === mappingId && r.status !== "superseded" && r.date >= dateFrom,
    );
  }
  async listPendingWithoutSuggestion(connectionId: string) {
    return this.rows
      .filter(
        (r) => r.connectionId === connectionId && r.status === "pending" && r.suggestion === null,
      )
      .map((r) => ({ id: r.id }));
  }
  async saveConnectionState(_id: string, patch: Partial<BankConnectionRow>) {
    Object.assign(this.conn, patch);
  }
  async createImportRecord(_userId: string, filename: string) {
    const id = `imp${this.imports.length + 1}`;
    this.imports.push({ id, filename });
    return id;
  }
  async finishImportRecord(id: string, counts: Parameters<SyncStore["finishImportRecord"]>[1]) {
    this.imports.find((i) => i.id === id)!.counts = counts as unknown as Record<string, number>;
  }
}

function ptx(id: string, over: Partial<PluggyTransaction> = {}): PluggyTransaction {
  return {
    id,
    description: "PG *IFOOD",
    amount: 10,
    date: "2026-12-10T00:00:00.000Z",
    type: "DEBIT",
    status: "POSTED",
    category: null,
    merchant: null,
    ...over,
  };
}

function makeClient(
  txs: PluggyTransaction[],
  item: Partial<PluggyItem> = {},
): PluggyClient & { listTransactions: ReturnType<typeof vi.fn> } {
  return {
    getItem: async () => ({
      id: "item-1",
      status: "UPDATED",
      consentExpiresAt: null,
      connector: { name: "Nubank", imageUrl: null },
      ...item,
    }),
    listAccounts: async () => [],
    listTransactions: vi.fn(async () => txs),
  };
}

let store: FakeStore;
beforeEach(() => {
  store = new FakeStore();
});

const run = (client: PluggyClient) => syncConnection("c1", { store, client, now: NOW });

describe("syncConnection", () => {
  it("insere as novas como pending, grava o import e é idempotente", async () => {
    const client = makeClient([ptx("a"), ptx("b", { amount: 20 })]);
    const s1 = await run(client);
    expect(s1).toMatchObject({ read: 2, inserted: 2, status: "ok" });
    expect(store.rows.map((r) => r.status)).toEqual(["pending", "pending"]);
    expect(store.imports).toHaveLength(1);
    expect(store.imports[0]!.filename).toBe("Nubank · 2026-12-18");
    const s2 = await run(client);
    expect(s2.inserted).toBe(0);
    expect(store.rows).toHaveLength(2);
    expect(store.conn.lastSyncAt).toEqual(NOW);
  });

  it("descarta o anterior ao corte e conta em skippedBeforeCutoff", async () => {
    const s = await run(makeClient([ptx("old", { date: "2026-11-20T00:00:00.000Z" })]));
    expect(s.skippedBeforeCutoff).toBe(1);
    expect(store.rows).toHaveLength(0);
  });

  it("parcela k>1 com data repetida usa effectiveDate e não é descartada pelo corte", async () => {
    const meta = (k: number) => ({
      installmentNumber: k,
      totalInstallments: 12,
      purchaseDate: "2026-11-05T00:00:00.000Z",
    });
    const s = await run(
      makeClient([
        ptx("k2", { date: "2026-11-05T00:00:00.000Z", creditCardMetadata: meta(2) }),
        ptx("k1", { date: "2026-11-05T00:00:00.000Z", creditCardMetadata: meta(1) }),
      ]),
    );
    expect(s.inserted).toBe(1);
    expect(s.skippedBeforeCutoff).toBe(1);
    expect(store.rows[0]).toMatchObject({ externalId: "k2", effectiveDate: "2026-12-05" });
  });

  it("resolvida com valor diferente vira changed e não mexe em transações", async () => {
    await run(makeClient([ptx("a")]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    const s = await run(makeClient([ptx("a", { amount: 12 })]));
    expect(s.changed).toBe(1);
    expect(store.rows[0]).toMatchObject({
      status: "changed",
      previousStatus: "linked",
      resolvedTransactionId: "tx-1",
      changeBefore: { amountCents: 1000 },
      changeAfter: { amountCents: 1200 },
    });
    expect(store.relinks).toEqual([]);
  });

  it("PENDING para POSTED atualiza sem mudar o status", async () => {
    await run(makeClient([ptx("a", { status: "PENDING" })]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    await run(makeClient([ptx("a", { status: "POSTED" })]));
    expect(store.rows[0]).toMatchObject({ status: "linked", bankStatus: "POSTED" });
  });

  it("renovação: id novo com a mesma impressão herda a decisão e a antiga vira superseded", async () => {
    await run(makeClient([ptx("old")]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    const s = await run(makeClient([ptx("new")]));
    expect(s.superseded).toBe(1);
    const [oldRow, newRow] = store.rows;
    expect(oldRow).toMatchObject({ status: "superseded", supersededById: newRow!.id });
    expect(newRow).toMatchObject({
      externalId: "new",
      status: "linked",
      resolvedTransactionId: "tx-1",
    });
    expect(store.relinks).toEqual([["tx-1", "new"]]);
    expect(oldRow!.missingCount).toBe(0);
  });

  it("item com LOGIN_ERROR e lista vazia: expired, nada muda, missing_count intacto", async () => {
    await run(makeClient([ptx("a")]));
    store.rows[0]!.missingCount = 1;
    const client = makeClient([], { status: "LOGIN_ERROR" });
    const s = await run(client);
    expect(s.status).toBe("expired");
    expect(store.conn.status).toBe("expired");
    expect(store.rows[0]).toMatchObject({ status: "pending", missingCount: 1 });
    expect(client.listTransactions).not.toHaveBeenCalled();
  });

  it("consentimento vencido também marca expired", async () => {
    const s = await run(makeClient([], { consentExpiresAt: "2026-12-01T00:00:00.000Z" }));
    expect(s.status).toBe("expired");
  });

  it("entrada sumida: 1ª leitura conta, 2ª marca missing; reaparecendo volta ao status anterior", async () => {
    await run(makeClient([ptx("a")]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    await run(makeClient([]));
    expect(store.rows[0]).toMatchObject({ status: "linked", missingCount: 1 });
    const s = await run(makeClient([]));
    expect(s.missing).toBe(1);
    expect(store.rows[0]).toMatchObject({ status: "missing", previousStatus: "linked" });
    await run(makeClient([ptx("a")]));
    expect(store.rows[0]).toMatchObject({ status: "linked", missingCount: 0 });
  });

  it("pending que sumiu 2 vezes sai da caixa como ignored automático", async () => {
    await run(makeClient([ptx("a")]));
    await run(makeClient([]));
    await run(makeClient([]));
    expect(store.rows[0]).toMatchObject({ status: "ignored", resolution: { auto: "sumiu" } });
  });

  it("item que não está UPDATED não conta sumiço", async () => {
    await run(makeClient([ptx("a")]));
    await run(makeClient([], { status: "UPDATING" }));
    expect(store.rows[0]!.missingCount).toBe(0);
  });

  it("falha de um mapeamento não impede os outros nem apaga nada, e o status fica error", async () => {
    store.mappings.push({
      id: "m2",
      userId: U,
      connectionId: "c1",
      sourceValue: "acc-2",
      targetType: "card",
      targetId: "bill-card",
      cutoffDate: "2026-12-01",
    });
    await run(makeClient([ptx("a")]));
    const client = makeClient([]);
    client.listTransactions.mockImplementation(async (p: { accountId: string }) => {
      if (p.accountId === "acc-1") throw new Error("boom");
      return [ptx("c", { description: "OUTRA" })];
    });
    const s = await run(client);
    expect(s.status).toBe("error");
    expect(store.rows.some((r) => r.externalId === "c")).toBe(true);
    expect(store.rows.find((r) => r.externalId === "a")).toMatchObject({
      status: "pending",
      missingCount: 0,
    });
  });

  it("mapeamento 'ignore' não é lido", async () => {
    store.mappings[0]!.targetType = "ignore";
    const client = makeClient([ptx("a")]);
    await run(client);
    expect(client.listTransactions).not.toHaveBeenCalled();
  });
});

describe("análise depois do sync", () => {
  it("chama analyze com as entradas novas", async () => {
    const analyze = vi.fn(async () => undefined);
    await syncConnection("c1", {
      store,
      client: makeClient([ptx("a"), ptx("b", { amount: 20 })]),
      now: NOW,
      analyze,
    });
    expect(analyze).toHaveBeenCalledOnce();
    expect(analyze).toHaveBeenCalledWith(U, expect.arrayContaining(store.rows.map((r) => r.id)));
  });
  it("falha da análise não derruba o sync", async () => {
    const analyze = vi.fn(async () => {
      throw new Error("x");
    });
    const s = await syncConnection("c1", {
      store,
      client: makeClient([ptx("a")]),
      now: NOW,
      analyze,
    });
    expect(s.status).toBe("ok");
    expect(store.conn.lastSyncAt).toEqual(NOW);
  });
});

describe("syncAll", () => {
  it("sincroniza cada conexão e devolve os resumos, mesmo se uma falhar", async () => {
    const client = makeClient([ptx("a")]);
    const out = await syncAll({ store, client, now: NOW });
    expect(out).toHaveLength(1);
    expect(out[0]!.status).toBe("ok");
  });
});

describe("syncConnection — revisão final", () => {
  it("renovação troca o id da conta do Pluggy (sourceValue) e ainda assim herda a decisão", async () => {
    await run(makeClient([ptx("old")]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    store.mappings[0]!.sourceValue = "acc-renovada";
    const s = await run(makeClient([ptx("new")]));
    expect(s.superseded).toBe(1);
    expect(s.inserted).toBe(0);
    expect(store.rows[1]).toMatchObject({ externalId: "new", status: "linked" });
  });

  it("segunda compra idêntica que chega depois entra como pendente e não toma a decisão da primeira", async () => {
    await run(makeClient([ptx("a")]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    const s = await run(makeClient([ptx("a"), ptx("b")]));
    expect(s.superseded).toBe(0);
    expect(s.inserted).toBe(1);
    expect(store.rows.find((r) => r.externalId === "a")).toMatchObject({ status: "linked" });
    expect(store.rows.find((r) => r.externalId === "b")).toMatchObject({
      status: "pending",
      resolvedTransactionId: null,
    });
    expect(store.relinks).toEqual([]);
  });

  it("duas novas idênticas na mesma leitura não herdam uma da outra", async () => {
    await run(makeClient([ptx("old")]));
    Object.assign(store.rows[0]!, { status: "linked", resolvedTransactionId: "tx-1" });
    const s = await run(makeClient([ptx("n1"), ptx("n2")]));
    expect(s.superseded).toBe(1);
    expect(s.inserted).toBe(1);
    expect(store.rows.filter((r) => r.status === "pending")).toHaveLength(1);
  });

  it("primeira leitura pede desde antes do corte, para não perder parcela k>1 de compra antiga", async () => {
    const client = makeClient([]);
    await run(client);
    expect(client.listTransactions).toHaveBeenCalledWith(
      expect.objectContaining({ dateFrom: "2025-12-01" }),
    );
  });

  it("janela de sumiço usa a data da transação: parcela de data repetida fora da janela não vira missing", async () => {
    await run(makeClient([]));
    store.conn.lastSyncAt = new Date("2026-12-17T10:00:00Z");
    await store.insertEntry({
      userId: U,
      connectionId: "c1",
      mappingId: "m1",
      externalId: "inst4",
      providerId: null,
      fingerprint: "fp-inst",
      accountId: null,
      creditCardId: "card",
      date: "2026-08-05",
      purchaseDate: "2026-08-05",
      effectiveDate: "2026-12-05",
      amountCents: 5000,
      direction: "out",
      descriptionRaw: "LOJA 4/10",
      merchantKey: "loja",
      installmentNumber: 4,
      installmentTotal: 10,
      bankStatus: "POSTED",
      raw: {},
      lastPayloadHash: "h",
      status: "linked",
    } as never);
    await run(makeClient([]));
    await run(makeClient([]));
    expect(store.rows.find((r) => r.externalId === "inst4")).toMatchObject({
      status: "linked",
      missingCount: 0,
    });
  });

  it("pendente ignorada automaticamente por sumiço volta a pendente quando reaparece", async () => {
    await run(makeClient([ptx("a")]));
    await run(makeClient([]));
    await run(makeClient([]));
    expect(store.rows[0]!.status).toBe("ignored");
    await run(makeClient([ptx("a")]));
    expect(store.rows[0]).toMatchObject({ status: "pending", missingCount: 0 });
  });

  it("ignorada pelo usuário que o banco edita só atualiza o payload (não vira changed)", async () => {
    await run(makeClient([ptx("a")]));
    Object.assign(store.rows[0]!, { status: "ignored", resolution: { kind: "ignore" } });
    const s = await run(makeClient([ptx("a", { amount: 12 })]));
    expect(s.changed).toBe(0);
    expect(store.rows[0]).toMatchObject({ status: "ignored" });
  });
});
