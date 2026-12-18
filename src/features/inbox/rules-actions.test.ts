// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { merchantKey } from "./merchant-key";
import {
  deleteRule,
  saveRule,
  shouldOfferRule,
  updateRule,
  type RuleRecord,
  type RulesStore,
} from "./rules";

const U = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const CAT = "44444444-4444-4444-8444-444444444444";
const ACC = "22222222-2222-4222-8222-222222222222";
const CARD = "33333333-3333-4333-8333-333333333333";
const STRANGER = "55555555-5555-4555-8555-555555555555";

function fakeStore(init: { cats?: string[]; dests?: string[] } = {}) {
  const rows: (RuleRecord & { userId: string })[] = [];
  let seq = 0;
  const key = (r: Pick<RuleRecord, "matchKey" | "matchType" | "appliesTo">) =>
    `${r.matchKey}|${r.matchType}|${r.appliesTo}`;
  const store: RulesStore = {
    async list(userId) {
      return rows.filter((r) => r.userId === userId);
    },
    async findByKey(userId, k, type, scope) {
      return (
        rows.find(
          (r) =>
            r.userId === userId &&
            key(r) === key({ matchKey: k, matchType: type, appliesTo: scope }),
        ) ?? null
      );
    },
    async insert(userId, v) {
      const r = { id: `r${++seq}`, userId, hits: 0, ...v } as RuleRecord & { userId: string };
      rows.push(r);
      return r;
    },
    async update(userId, id, patch) {
      const r = rows.find((x) => x.id === id && x.userId === userId);
      if (!r) return null;
      Object.assign(r, patch);
      return r;
    },
    async remove(userId, id) {
      const i = rows.findIndex((x) => x.id === id && x.userId === userId);
      if (i < 0) return false;
      rows.splice(i, 1);
      return true;
    },
    async ownsCategory(userId, id) {
      return userId === U && (init.cats ?? [CAT]).includes(id);
    },
    async ownsDestination(userId, id) {
      return userId === U && (init.dests ?? [ACC, CARD]).includes(id);
    },
  };
  return { store, rows };
}

const base = {
  matchKey: "padaria sao joao",
  matchType: "exact" as const,
  displayName: "Padaria",
  categoryId: CAT,
  appliesTo: "any",
};

describe("saveRule", () => {
  it("salvar duas vezes a mesma chave atualiza em vez de duplicar", async () => {
    const f = fakeStore();
    const a = await saveRule(U, base, f.store);
    const b = await saveRule(U, { ...base, displayName: "Padaria São João" }, f.store);
    expect(a).toMatchObject({ ok: true, data: { created: true } });
    expect(b).toMatchObject({ ok: true, data: { created: false } });
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ displayName: "Padaria São João", hits: 0 });
  });

  it("normaliza a chave com merchantKey", async () => {
    const f = fakeStore();
    await saveRule(U, { ...base, matchKey: "PIX  Padaria São João 123456" }, f.store);
    expect(f.rows[0]!.matchKey).toBe(merchantKey("PIX  Padaria São João 123456"));
  });

  it("matchKey vazio (ou só ruído) → erro", async () => {
    const f = fakeStore();
    expect((await saveRule(U, { ...base, matchKey: "   " }, f.store)).ok).toBe(false);
    expect((await saveRule(U, { ...base, matchKey: "1234 !!!" }, f.store)).ok).toBe(false);
    expect(f.rows).toHaveLength(0);
  });

  it("nome vazio → erro", async () => {
    const f = fakeStore();
    expect((await saveRule(U, { ...base, displayName: "  " }, f.store)).ok).toBe(false);
  });

  it("categoria de outro usuário → erro", async () => {
    const f = fakeStore({ cats: [] });
    expect((await saveRule(U, base, f.store)).ok).toBe(false);
    expect(f.rows).toHaveLength(0);
  });

  it("sem categoria é permitido", async () => {
    const f = fakeStore();
    expect((await saveRule(U, { ...base, categoryId: null }, f.store)).ok).toBe(true);
  });

  it("appliesTo com uuid que não é conta nem cartão do usuário → erro", async () => {
    const f = fakeStore();
    expect((await saveRule(U, { ...base, appliesTo: STRANGER }, f.store)).ok).toBe(false);
    expect((await saveRule(U, { ...base, appliesTo: ACC }, f.store)).ok).toBe(true);
    expect((await saveRule(U, { ...base, appliesTo: "card" }, f.store)).ok).toBe(true);
    expect((await saveRule(U, { ...base, appliesTo: "qualquer" }, f.store)).ok).toBe(false);
  });
});

describe("updateRule e deleteRule", () => {
  it("editar o nome mantém o resto", async () => {
    const f = fakeStore();
    await saveRule(U, base, f.store);
    const id = f.rows[0]!.id;
    expect((await updateRule(U, id, { displayName: "Padaria 2" }, f.store)).ok).toBe(true);
    expect(f.rows[0]).toMatchObject({ displayName: "Padaria 2", categoryId: CAT });
  });

  it("editar com categoria de outro usuário → erro e nada muda", async () => {
    const f = fakeStore();
    await saveRule(U, base, f.store);
    const id = f.rows[0]!.id;
    f.store.ownsCategory = async () => false;
    expect((await updateRule(U, id, { categoryId: STRANGER }, f.store)).ok).toBe(false);
    expect(f.rows[0]!.categoryId).toBe(CAT);
  });

  it("editar regra de outro usuário → erro", async () => {
    const f = fakeStore();
    await saveRule(U, base, f.store);
    expect((await updateRule(OTHER, f.rows[0]!.id, { displayName: "x" }, f.store)).ok).toBe(false);
    expect(f.rows[0]!.displayName).toBe("Padaria");
  });

  it("excluir regra de outro usuário → erro e nada some", async () => {
    const f = fakeStore();
    await saveRule(U, base, f.store);
    expect((await deleteRule(OTHER, f.rows[0]!.id, f.store)).ok).toBe(false);
    expect(f.rows).toHaveLength(1);
  });

  it("excluir a própria regra remove", async () => {
    const f = fakeStore();
    await saveRule(U, base, f.store);
    expect((await deleteRule(U, f.rows[0]!.id, f.store)).ok).toBe(true);
    expect(f.rows).toHaveLength(0);
  });
});

describe("shouldOfferRule", () => {
  const sug = { name: "Padaria", categoryId: CAT };
  it("não oferece quando nome e categoria seguem a sugestão", () => {
    expect(shouldOfferRule(sug, { name: "Padaria", categoryId: CAT })).toBe(false);
    expect(shouldOfferRule(sug, { name: "  padaria ", categoryId: CAT })).toBe(false);
  });
  it("oferece quando o nome muda", () => {
    expect(shouldOfferRule(sug, { name: "Pão e Cia", categoryId: CAT })).toBe(true);
  });
  it("oferece quando a categoria muda", () => {
    expect(shouldOfferRule(sug, { name: "Padaria", categoryId: null })).toBe(true);
    expect(shouldOfferRule(sug, { name: "Padaria", categoryId: "x" })).toBe(true);
  });
  it("sem sugestão não há o que sobrescrever", () => {
    expect(shouldOfferRule(null, { name: "Padaria", categoryId: CAT })).toBe(false);
  });
  it("sugestão sem nome: oferece se o usuário deu um nome", () => {
    expect(
      shouldOfferRule({ name: null, categoryId: null }, { name: "Padaria", categoryId: null }),
    ).toBe(true);
  });
});

describe("guarda das ações de regras", () => {
  const getUser = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    getUser.mockReset();
  });

  async function load() {
    const store = {
      list: vi.fn(async () => []),
      findByKey: vi.fn(),
      insert: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      ownsCategory: vi.fn(),
      ownsDestination: vi.fn(),
    };
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({ auth: { getUser: () => getUser() } }),
    }));
    vi.doMock("next/cache", () => ({ revalidatePath: vi.fn() }));
    vi.doMock("@/features/bank-sync/connections-repo", () => ({
      createDbConnectionsRepo: () => ({}),
    }));
    vi.doMock("@/features/bank-sync/pluggy-client", () => ({ createPluggyClient: () => ({}) }));
    vi.doMock("@/features/bank-sync/run", () => ({ runSyncAll: vi.fn() }));
    vi.doMock("./rules-store", () => ({ createDbRulesStore: () => store }));
    process.env.PLUGGY_CLIENT_ID = "id";
    process.env.PLUGGY_CLIENT_SECRET = "s";
    process.env.PLUGGY_ALLOWED_USER_ID = U;
    return { actions: await import("./rules-actions"), store };
  }

  it("sem sessão: erro e o store não é tocado", async () => {
    const { actions, store } = await load();
    getUser.mockResolvedValue({ data: { user: null } });
    for (const r of [
      await actions.saveRuleAction({ ...base }),
      await actions.updateRuleAction({ id: ACC, displayName: "x" }),
      await actions.deleteRuleAction({ id: ACC }),
      await actions.listRulesAction(),
    ]) {
      expect(r).toMatchObject({ ok: false });
    }
    for (const fn of Object.values(store)) expect(fn).not.toHaveBeenCalled();
  });

  it("sem isPluggyUser: erro e o store não é tocado", async () => {
    const { actions, store } = await load();
    getUser.mockResolvedValue({ data: { user: { id: OTHER } } });
    expect(await actions.listRulesAction()).toMatchObject({ ok: false });
    expect(await actions.deleteRuleAction({ id: ACC })).toMatchObject({ ok: false });
    for (const fn of Object.values(store)) expect(fn).not.toHaveBeenCalled();
  });

  it("id que não é uuid → erro", async () => {
    const { actions, store } = await load();
    getUser.mockResolvedValue({ data: { user: { id: U } } });
    expect(await actions.deleteRuleAction({ id: "abc" })).toMatchObject({ ok: false });
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("listar chama o store com o userId da sessão", async () => {
    const { actions, store } = await load();
    getUser.mockResolvedValue({ data: { user: { id: U } } });
    expect(await actions.listRulesAction()).toMatchObject({ ok: true });
    expect(store.list).toHaveBeenCalledWith(U);
  });
});
