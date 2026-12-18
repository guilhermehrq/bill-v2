// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BankEntryRow } from "@/db/schema";
import { confirmBatch, previewBatch, type BatchDeps } from "./batch";
import { ACC, ACC2, CARD, CAT, OTHER, U, entry, makeFake, tx } from "./resolve/test-helpers";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const cand = [{ transactionId: "t1", score: 95, band: "high" as const, explanation: "" }];
const sug = (over: Record<string, unknown> = {}) => ({
  action: "create",
  confidence: "high",
  candidates: [],
  name: "Café",
  categoryId: CAT,
  origin: "regra",
  ...over,
});
const e = (id: string, suggestion: unknown, over: Partial<BankEntryRow> = {}) =>
  entry({ id, externalId: `ext-${id}`, suggestion, ...over });

function build(entries: BankEntryRow[], extra: Parameters<typeof makeFake>[0] = {}) {
  const f = makeFake({
    entries,
    txs: { t1: tx(), t2: tx({ id: "t2", amountCents: 9999 }) },
    ...extra,
  });
  const deps: BatchDeps = {
    resolve: f.deps,
    today: "2026-12-10",
    listPending: async () => [...f.entries.values()].map((x) => ({ ...x })),
  };
  return { f, deps };
}

const eligible = () => [
  e("a-link", sug({ action: "link", candidates: cand, name: null, categoryId: null })),
  e("b-create", sug()),
  e("c-ign", sug({ action: "ignorePayment", pairEntryId: "z" }), {
    accountId: null,
    creditCardId: CARD,
    direction: "in",
  }),
  e("d-t1", sug({ action: "transfer", pairEntryId: "d-t2" }), { pairEntryId: "d-t2" }),
  e("d-t2", sug({ action: "transfer", pairEntryId: "d-t1" }), {
    pairEntryId: "d-t1",
    accountId: ACC2,
    direction: "in",
    date: "2026-12-11" === "x" ? "" : "2026-12-10",
  }),
];

describe("previewBatch", () => {
  it("inclui vínculo sem diferença, criar, ignorar crédito e uma transferência com par (uma vez)", async () => {
    const { deps } = build(eligible());
    const p = await previewBatch(U, deps);
    expect(p.items.map((i) => i.entryId)).toEqual(["a-link", "b-create", "c-ign", "d-t1"]);
    expect(p.count).toBe(4);
    expect(p.totalCents).toBe(20000);
    expect(p.items.map((i) => i.action)).toEqual(["link", "create", "ignorePayment", "transfer"]);
  });

  it.each([
    ["payInvoice", sug({ action: "payInvoice", invoiceId: "i" }), {}],
    ["invoiceShort", sug({ action: "invoiceShort", invoiceId: "i", missingCents: 1 }), {}],
    ["createRefund", sug({ action: "createRefund" }), {}],
    [
      "createOneInstallment com offerRest",
      sug({ action: "createOneInstallment", offerRest: { from: 2, total: 6 } }),
      {},
    ],
    ["createOneInstallment sem offerRest", sug({ action: "createOneInstallment" }), {}],
    ["confiança média", sug({ confidence: "medium" }), {}],
    ["criar sem categoria", sug({ categoryId: null }), {}],
    ["criar sem nome", sug({ name: "" }), {}],
    ["transferência sem par", sug({ action: "transfer" }), {}],
    ["sem sugestão", null, {}],
    ["entrada futura", sug(), { date: "2026-12-20", effectiveDate: "2026-12-20" }],
    ["entrada de outro usuário", sug(), { userId: OTHER }],
    ["já resolvida", sug(), { status: "linked" as const }],
  ])("exclui: %s", async (_n, suggestion, over) => {
    const { deps } = build([e("x", suggestion, over)]);
    expect((await previewBatch(U, deps)).count).toBe(0);
  });

  it("exclui vínculo com diferença de valor e com diferença de data", async () => {
    const link = (id: string, over: Partial<BankEntryRow>) =>
      e(id, sug({ action: "link", candidates: cand, name: null, categoryId: null }), over);
    const { deps } = build([
      link("v", { amountCents: 6000 }),
      link("d", { date: "2026-12-09", effectiveDate: "2026-12-09" }),
    ]);
    expect((await previewBatch(U, deps)).count).toBe(0);
  });

  it("exclui compra no cartão que cai em fatura paga", async () => {
    const { deps } = build([e("c", sug(), { accountId: null, creditCardId: CARD })], {
      invoices: [
        {
          id: "inv",
          referenceMonth: "2026-12-01",
          totalCents: 5000,
          paidCents: 5000,
          closingDay: 25,
        },
      ],
    });
    expect((await previewBatch(U, deps)).count).toBe(0);
  });

  it("compra parcelada exclui se qualquer fatura envolvida é de risco", async () => {
    const inst = e("p", sug({ action: "createInstallments", from: 1, total: 3 }), {
      accountId: null,
      creditCardId: CARD,
      installmentNumber: 1,
      installmentTotal: 3,
    });
    const ok = build([inst]);
    expect((await previewBatch(U, ok.deps)).count).toBe(1);
    const risky = build([inst], {
      invoices: [
        {
          id: "inv",
          referenceMonth: "2027-01-01",
          totalCents: 5000,
          paidCents: 2000,
          closingDay: 25,
        },
      ],
    });
    expect((await previewBatch(U, risky.deps)).count).toBe(0);
  });
});

describe("confirmBatch", () => {
  const seen = async (deps: BatchDeps) => {
    const p = await previewBatch(U, deps);
    return {
      entryIds: p.items.map((i) => i.entryId),
      expected: { count: p.count, totalCents: p.totalCents },
    };
  };

  it("aplica o conjunto inteiro quando o que o usuário viu confere", async () => {
    const { f, deps } = build(eligible());
    f.deps.createTransaction.mockImplementation(async (_u: string, input: { type: string }) =>
      input.type === "transfer"
        ? { ok: true, data: { id: "to", ids: ["to", "ti"] } }
        : { ok: true, data: { id: "n1", ids: ["n1"] } },
    );
    const r = await confirmBatch(U, await seen(deps), deps);
    expect(r).toEqual({ ok: true, data: { applied: 4, skipped: [] } });
    expect(f.entries.get("a-link")!.status).toBe("linked");
    expect(f.entries.get("b-create")!.status).toBe("created");
    expect(f.entries.get("c-ign")!.status).toBe("ignored");
    expect(f.entries.get("d-t1")!.status).toBe("created");
    expect(f.entries.get("d-t2")!.status).toBe("created");
  });

  it("expected desatualizado (entrou mais um item): erro e nada é aplicado", async () => {
    const entries = eligible();
    const { f, deps } = build(entries);
    const seenBefore = await seen(deps);
    f.entries.set("late", e("late", sug()));
    const r = await confirmBatch(U, seenBefore, deps);
    expect(r.ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("a-link")!.status).toBe("pending");
  });

  it("totalCents diferente: erro", async () => {
    const { deps } = build(eligible());
    const s = await seen(deps);
    const r = await confirmBatch(U, { ...s, expected: { ...s.expected, totalCents: 1 } }, deps);
    expect(r.ok).toBe(false);
  });

  it("entryIds que não são o conjunto do servidor: erro", async () => {
    const { deps } = build(eligible());
    const s = await seen(deps);
    expect((await confirmBatch(U, { ...s, entryIds: ["a-link"] }, deps)).ok).toBe(false);
  });

  it("a falha de um item cai em skipped e os outros são aplicados", async () => {
    const { f, deps } = build([
      e("a-link", sug({ action: "link", candidates: cand, name: null, categoryId: null })),
      e("b-create", sug()),
    ]);
    f.deps.createTransaction.mockResolvedValueOnce({ ok: false, error: "boom" });
    const r = await confirmBatch(U, await seen(deps), deps);
    expect(r).toEqual({
      ok: true,
      data: { applied: 1, skipped: [{ entryId: "b-create", reason: "boom" }] },
    });
    expect(f.entries.get("b-create")!.status).toBe("pending");
    expect(f.entries.get("a-link")!.status).toBe("linked");
  });

  it("item que virou resolving por outra chamada cai em skipped", async () => {
    const { f, deps } = build([e("a", sug()), e("b", sug())]);
    const s = await seen(deps);
    f.entries.get("a")!.status = "resolving"; // outra chamada ganhou depois de a lista ser lida
    const r = await confirmBatch(U, s, {
      ...deps,
      listPending: async () => [
        entry({ id: "a", suggestion: sug() }),
        entry({ id: "b", suggestion: sug() }),
      ],
    });
    expect(r.ok && r.data.applied).toBe(1);
    expect(r.ok && r.data.skipped.map((x) => x.entryId)).toEqual(["a"]);
    expect(f.deps.createTransaction).toHaveBeenCalledTimes(1);
  });

  it("só considera entradas do usuário da sessão", async () => {
    const { deps } = build([e("mine", sug()), e("theirs", sug(), { userId: OTHER })]);
    const p = await previewBatch(U, deps);
    expect(p.items.map((i) => i.entryId)).toEqual(["mine"]);
  });
});

void ACC;
