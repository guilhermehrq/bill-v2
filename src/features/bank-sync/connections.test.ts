import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluggyAccount, PluggyClient } from "./pluggy-client";
import {
  addConnection,
  confirmRenewal,
  renewConnection,
  saveMapping,
  type ConnectionsRepo,
  type MappingInfo,
} from "./connections";
import { buildOverview } from "./overview";

const U = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-18T15:00:00Z");
const CONN = "33333333-3333-4333-8333-333333333333";
const A1 = "44444444-4444-4444-8444-444444444444";

const acc = (
  id: string,
  type: "BANK" | "CREDIT",
  over: Partial<PluggyAccount> = {},
): PluggyAccount => ({
  id,
  type,
  subtype: null,
  name: "Nubank",
  number: "1234",
  marketingName: null,
  ...over,
});

function makeRepo() {
  const repo = {
    findConnection: vi.fn(async () => ({
      id: CONN,
      externalItemId: "item-1",
      institutionName: "Nubank",
    })),
    findConnectionByItem: vi.fn(async () => null),
    insertConnection: vi.fn(async () => ({ id: CONN })),
    listMappings: vi.fn(async (): Promise<MappingInfo[]> => []),
    upsertMapping: vi.fn(async () => undefined),
    ownsAccount: vi.fn(async () => true),
    ownsCard: vi.fn(async () => true),
    applyRenewal: vi.fn(async () => undefined),
  };
  return repo satisfies ConnectionsRepo;
}

function makeClient(accounts: PluggyAccount[] = []): PluggyClient {
  return {
    getItem: vi.fn(async (id: string) => ({
      id,
      status: "UPDATED",
      consentExpiresAt: null,
      connector: { name: "Nubank", imageUrl: null },
    })),
    listAccounts: vi.fn(async () => accounts),
    listTransactions: vi.fn(async () => []),
  };
}

let repo: ReturnType<typeof makeRepo>;
beforeEach(() => {
  repo = makeRepo();
});

describe("addConnection", () => {
  it("grava a conexão depois de validar o item", async () => {
    const r = await addConnection(U, "item-9", { client: makeClient(), repo });
    expect(r.ok).toBe(true);
    expect(repo.insertConnection).toHaveBeenCalledOnce();
  });
  it("item que a API não reconhece não grava nada", async () => {
    const client = makeClient();
    client.getItem = vi.fn(async () => {
      throw new Error("404");
    });
    const r = await addConnection(U, "item-x", { client, repo });
    expect(r.ok).toBe(false);
    expect(repo.insertConnection).not.toHaveBeenCalled();
  });
  it("itemId repetido para o mesmo usuário é erro claro", async () => {
    repo.findConnectionByItem.mockResolvedValue({ id: "outra" } as never);
    const r = await addConnection(U, "item-1", { client: makeClient(), repo });
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("já") });
  });
});

describe("saveMapping", () => {
  const base = { connectionId: CONN, pluggyAccountId: "pa1", cutoffDate: "2026-12-01" };
  const deps = (accounts: PluggyAccount[]) => ({ client: makeClient(accounts), repo, now: NOW });

  it("liga conta BANK a uma conta do Bill e guarda o rótulo mascarado", async () => {
    const r = await saveMapping(
      U,
      { ...base, target: { type: "account", id: A1 } },
      deps([acc("pa1", "BANK")]),
    );
    expect(r.ok).toBe(true);
    expect(repo.upsertMapping).toHaveBeenCalledWith(
      U,
      expect.objectContaining({
        sourceType: "account",
        sourceValue: "pa1",
        targetType: "account",
        targetId: A1,
        externalLabel: "Nubank ••1234",
        cutoffDate: "2026-12-01",
      }),
    );
  });
  it("BANK para cartão é recusado", async () => {
    const r = await saveMapping(
      U,
      { ...base, target: { type: "card", id: A1 } },
      deps([acc("pa1", "BANK")]),
    );
    expect(r.ok).toBe(false);
    expect(repo.upsertMapping).not.toHaveBeenCalled();
  });
  it("CREDIT para conta é recusado", async () => {
    const r = await saveMapping(
      U,
      { ...base, target: { type: "account", id: A1 } },
      deps([acc("pa1", "CREDIT")]),
    );
    expect(r.ok).toBe(false);
  });
  it("destino de outro usuário (ou arquivado) é recusado", async () => {
    repo.ownsAccount.mockResolvedValue(false);
    const r = await saveMapping(
      U,
      { ...base, target: { type: "account", id: A1 } },
      deps([acc("pa1", "BANK")]),
    );
    expect(r.ok).toBe(false);
    expect(repo.upsertMapping).not.toHaveBeenCalled();
  });
  it("data de corte inexistente (2026-02-31) é recusada", async () => {
    const r = await saveMapping(
      U,
      { ...base, cutoffDate: "2026-02-31", target: { type: "account", id: A1 } },
      deps([acc("pa1", "BANK")]),
    );
    expect(r.ok).toBe(false);
  });
  it("sem data de corte usa o dia 1 do mês corrente em GMT-3", async () => {
    await saveMapping(
      U,
      { connectionId: CONN, pluggyAccountId: "pa1", target: { type: "account", id: A1 } },
      deps([acc("pa1", "BANK")]),
    );
    expect(repo.upsertMapping).toHaveBeenCalledWith(
      U,
      expect.objectContaining({ cutoffDate: "2026-12-01" }),
    );
  });
  it("'ignore' grava sem destino", async () => {
    await saveMapping(U, { ...base, target: "ignore" }, deps([acc("pa1", "BANK")]));
    expect(repo.upsertMapping).toHaveBeenCalledWith(
      U,
      expect.objectContaining({ targetType: "ignore", targetId: null }),
    );
  });
  it("conta que não existe no item é erro", async () => {
    const r = await saveMapping(U, { ...base, target: { type: "account", id: A1 } }, deps([]));
    expect(r.ok).toBe(false);
  });
});

describe("renovação", () => {
  const mapping = (
    sourceValue: string,
    label: string,
    sourceType: "account" | "card" = "account",
  ) =>
    ({
      id: `m-${sourceValue}`,
      sourceType,
      sourceValue,
      externalLabel: label,
    }) satisfies MappingInfo;

  it("casa 'Nubank ••1234' pelo rótulo e deixa o resto para confirmação", async () => {
    repo.listMappings.mockResolvedValue([
      mapping("old-1", "Nubank ••1234"),
      mapping("old-2", "Itaú ••9999", "card"),
    ]);
    const client = makeClient([
      acc("new-1", "BANK", { name: "Nubank", number: "1234" }),
      acc("new-2", "CREDIT", { name: "Itaú Black", number: "5555" }),
    ]);
    const r = await renewConnection(
      U,
      { connectionId: CONN, newItemId: "item-2" },
      { client, repo },
    );
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) throw new Error();
    expect(r.data.matched).toEqual([{ oldPluggyAccountId: "old-1", newPluggyAccountId: "new-1" }]);
    expect(r.data.needsConfirmation).toEqual([
      { pluggyAccountId: "old-2", candidates: [{ id: "new-2", label: "Itaú Black ••5555" }] },
    ]);
    expect(repo.applyRenewal).not.toHaveBeenCalled();
  });
  it("confirmRenewal só aplica quando todos os mapeamentos estão resolvidos", async () => {
    repo.listMappings.mockResolvedValue([
      mapping("old-1", "Nubank ••1234"),
      mapping("old-2", "Itaú ••9999", "card"),
    ]);
    const client = makeClient([
      acc("new-1", "BANK", { number: "1234" }),
      acc("new-2", "CREDIT", { name: "Itaú Black", number: "5555" }),
    ]);
    const partial = await confirmRenewal(
      U,
      { connectionId: CONN, newItemId: "item-2", choices: [] },
      { client, repo },
    );
    expect(partial.ok).toBe(false);
    expect(repo.applyRenewal).not.toHaveBeenCalled();
    const ok = await confirmRenewal(
      U,
      {
        connectionId: CONN,
        newItemId: "item-2",
        choices: [{ oldPluggyAccountId: "old-2", newPluggyAccountId: "new-2" }],
      },
      { client, repo },
    );
    expect(ok.ok).toBe(true);
    expect(repo.applyRenewal).toHaveBeenCalledWith(
      U,
      CONN,
      expect.objectContaining({
        newItemId: "item-2",
        mappings: expect.arrayContaining([
          { mappingId: "m-old-1", newSourceValue: "new-1" },
          { mappingId: "m-old-2", newSourceValue: "new-2" },
        ]),
      }),
    );
  });
  it("escolha fora dos candidatos é recusada", async () => {
    repo.listMappings.mockResolvedValue([mapping("old-2", "Itaú ••9999", "card")]);
    const client = makeClient([acc("new-2", "CREDIT", { number: "5555" })]);
    const r = await confirmRenewal(
      U,
      {
        connectionId: CONN,
        newItemId: "item-2",
        choices: [{ oldPluggyAccountId: "old-2", newPluggyAccountId: "qualquer" }],
      },
      { client, repo },
    );
    expect(r.ok).toBe(false);
    expect(repo.applyRenewal).not.toHaveBeenCalled();
  });
});

describe("buildOverview", () => {
  it("não inclui raw nem credencial e calcula os dias para expirar", () => {
    const out = buildOverview(
      [
        {
          id: CONN,
          institutionName: "Nubank",
          institutionLogoUrl: null,
          status: "active",
          lastSyncAt: NOW,
          lastError: null,
          consentExpiresAt: new Date("2026-12-28T15:00:00Z"),
          externalItemId: "item-1",
        },
      ],
      [
        {
          connectionId: CONN,
          id: "m1",
          externalLabel: "Nubank ••1234",
          targetType: "account",
          targetId: A1,
          cutoffDate: "2026-12-01",
          sourceValue: "pa1",
        },
      ],
      new Map([[CONN, 3]]),
      NOW,
    );
    expect(out[0]).toMatchObject({ pending: 3, daysToExpire: 10 });
    const json = JSON.stringify(out);
    expect(json).not.toContain("raw");
    expect(json).not.toMatch(/secret|apiKey/i);
  });
});
