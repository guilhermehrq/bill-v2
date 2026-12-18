import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import type { BankEntryRow } from "@/db/schema";
import { analyzeEntries, type AnalyzeDeps, type AnalyzeStore, type Suggestion } from "./analyze";
import type { CandidateTx } from "./candidates";
import { inboxWhere, toInboxRow } from "./inbox-query";
import type { SpecialCtx } from "./special-cases";

const U = "u1";
const TODAY = "2026-12-18";

function entry(id: string, over: Partial<BankEntryRow> = {}): BankEntryRow {
  return {
    id,
    userId: U,
    connectionId: "c",
    mappingId: "m",
    externalId: `x-${id}`,
    accountId: "acc-1",
    creditCardId: null,
    date: "2026-12-10",
    purchaseDate: null,
    effectiveDate: "2026-12-10",
    amountCents: 1000,
    direction: "out",
    descriptionRaw: "PG *IFOOD",
    merchantKey: "ifood",
    installmentNumber: null,
    installmentTotal: null,
    bankStatus: "POSTED",
    raw: { secret: "payload", category: null },
    status: "pending",
    suggestion: null,
    ...over,
  } as unknown as BankEntryRow;
}

const cand = (id: string, over: Partial<CandidateTx> = {}): CandidateTx => ({
  id,
  date: "2026-12-10",
  amountCents: 1000,
  description: "Almoço",
  type: "expense",
  installmentNumber: null,
  installmentTotal: null,
  isPlanned: false,
  invoiceReferenceMonth: null,
  ...over,
});

const emptyCtx: SpecialCtx = {
  invoices: [],
  manualPayments: [],
  counterEntries: [],
  recentCardPurchases: [],
  hasLinkCandidate: false,
};

function setup(
  entries: BankEntryRow[],
  candidatesById: Record<string, CandidateTx[] | Error> = {},
) {
  const saved = new Map<string, { suggestion: Suggestion | null; pair: string | null }>();
  const writes: string[] = [];
  const hits: string[] = [];
  const store: AnalyzeStore = {
    loadEntries: async () => entries.map((e) => ({ entry: e, cutoff: "2026-12-01" })),
    saveSuggestion: async (_u, id, suggestion, pair) => {
      writes.push("saveSuggestion");
      saved.set(id, { suggestion, pair });
    },
    recordRuleHit: async (_u, ruleId) => {
      writes.push("recordRuleHit");
      hits.push(ruleId);
    },
  };
  const deps: AnalyzeDeps = {
    store,
    suggest: {
      loadRules: async () => [],
      loadResolvedByKey: async () => [],
      loadManualHistory: async () => [],
      loadCategoryMapping: async () => null,
    },
    loadCandidates: async (_u, e) => {
      const r = candidatesById[e.id] ?? [];
      if (r instanceof Error) throw r;
      return r;
    },
    loadSpecialCtx: async (_u, _e, hasLink) => ({ ...emptyCtx, hasLinkCandidate: hasLink }),
    today: TODAY,
  };
  return { deps, saved, writes, hits };
}

describe("analyzeEntries", () => {
  it("candidato alto → link com a faixa e a explicação", async () => {
    const { deps, saved } = setup([entry("e1")], {
      e1: [cand("t1", { isPlanned: true, description: "iFood" })],
    });
    await analyzeEntries(U, ["e1"], deps);
    const s = saved.get("e1")!.suggestion!;
    expect(s).toMatchObject({ action: "link", confidence: "high" });
    expect(s.candidates[0]).toMatchObject({ transactionId: "t1", band: "high" });
    expect(s.candidates[0]!.explanation).toContain("mesmo valor");
  });

  it("sem candidato e histórico forte → create com nome, categoria e origem", async () => {
    const { deps, saved } = setup([entry("e1")]);
    deps.suggest.loadResolvedByKey = async () => [
      { name: "iFood", categoryId: "c-del", resolvedAt: new Date(2026, 10, 1) },
      { name: "iFood", categoryId: "c-del", resolvedAt: new Date(2026, 10, 8) },
    ];
    await analyzeEntries(U, ["e1"], deps);
    expect(saved.get("e1")!.suggestion).toMatchObject({
      action: "create",
      confidence: "high",
      name: "iFood",
      categoryId: "c-del",
      origin: "como nas últimas 2 vezes",
    });
  });

  it("parcela 1/12 sem vínculo → createInstallments (caso especial)", async () => {
    const card = entry("e1", {
      accountId: null,
      creditCardId: "card-1",
      installmentNumber: 1,
      installmentTotal: 12,
    });
    const { deps, saved } = setup([card]);
    await analyzeEntries(U, ["e1"], deps);
    expect(saved.get("e1")!.suggestion).toMatchObject({ action: "createInstallments" });
  });

  it("duas entradas disputando o mesmo lançamento → uma link e a outra create", async () => {
    const { deps, saved } = setup([entry("e1"), entry("e2")], {
      e1: [cand("t1")],
      e2: [cand("t1")],
    });
    await analyzeEntries(U, ["e1", "e2"], deps);
    const actions = [
      saved.get("e1")!.suggestion!.action,
      saved.get("e2")!.suggestion!.action,
    ].sort();
    expect(actions).toEqual(["create", "link"]);
  });

  it("só escreve sugestão (e hits de regra): nada de transações", async () => {
    const { deps, writes } = setup([entry("e1")], { e1: [cand("t1")] });
    await analyzeEntries(U, ["e1"], deps);
    expect(new Set(writes)).toEqual(new Set(["saveSuggestion"]));
  });

  it("entrada futura é ignorada", async () => {
    const future = entry("e1", { date: "2026-12-25", effectiveDate: "2026-12-25" });
    const { deps, saved } = setup([future]);
    await analyzeEntries(U, ["e1"], deps);
    expect(saved.size).toBe(0);
  });

  it("erro em uma entrada grava null e não impede as outras", async () => {
    const { deps, saved } = setup([entry("e1"), entry("e2", { amountCents: 2000 })], {
      e1: new Error("boom"),
      e2: [cand("t2", { amountCents: 2000 })],
    });
    await analyzeEntries(U, ["e1", "e2"], deps);
    expect(saved.get("e1")).toEqual({ suggestion: null, pair: null });
    expect(saved.get("e2")!.suggestion).toMatchObject({ action: "link" });
  });

  it("regra que venceu soma um hit", async () => {
    const { deps, hits } = setup([entry("e1")]);
    deps.suggest.loadRules = async () => [
      {
        id: "r1",
        matchKey: "ifood",
        matchType: "exact",
        displayName: "Delivery",
        categoryId: null,
        appliesTo: "any",
      },
    ];
    await analyzeEntries(U, ["e1"], deps);
    expect(hits).toEqual(["r1"]);
  });

  it("grava o pair_entry_id da sugestão", async () => {
    const out = entry("e1", { amountCents: 50000, descriptionRaw: "PIX" });
    const { deps, saved } = setup([out]);
    deps.loadSpecialCtx = async (_u, _e, hasLink) => ({
      ...emptyCtx,
      hasLinkCandidate: hasLink,
      counterEntries: [
        {
          id: "eB",
          accountId: "acc-B",
          creditCardId: null,
          amountCents: 50000,
          direction: "in",
          effectiveDate: "2026-12-11",
          descriptionRaw: "PIX",
        },
      ],
    });
    await analyzeEntries(U, ["e1"], deps);
    expect(saved.get("e1")).toMatchObject({
      pair: "eB",
      suggestion: { action: "transfer", pairEntryId: "eB" },
    });
  });
});

describe("caixa de entrada (consulta)", () => {
  it("toInboxRow nunca devolve o payload bruto", () => {
    const row = toInboxRow(entry("e1"));
    expect(row).not.toHaveProperty("raw");
    expect(JSON.stringify(row)).not.toContain("payload");
  });

  it("inboxWhere filtra por userId e, na aba pendentes, só até hoje", () => {
    const q = new PgDialect().sqlToQuery(inboxWhere(U, { tab: "pending" }, TODAY));
    expect(q.params).toContain(U);
    expect(q.params).toContain(TODAY);
    expect(q.sql).toContain('"user_id"');
    expect(q.sql).toMatch(/"date" <= \$\d+/);
  });

  it("filtros de conta/cartão, confiança e ação entram na consulta", () => {
    const q = new PgDialect().sqlToQuery(
      inboxWhere(
        U,
        { tab: "pending", destination: "d1", confidence: "high", action: "link" },
        TODAY,
      ),
    );
    expect(q.params).toEqual(expect.arrayContaining(["d1", "high", "link"]));
  });
});
