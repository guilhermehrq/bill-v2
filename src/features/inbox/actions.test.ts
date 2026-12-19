// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const revalidatePath = vi.fn();
const m = vi.hoisted(() => ({
  linkEntry: vi.fn(),
  previewLink: vi.fn(),
  createFromEntry: vi.fn(),
  resolveTransfer: vi.fn(),
  resolvePayInvoice: vi.fn(),
  ignoreEntry: vi.fn(),
  applyChange: vi.fn(),
  keepAsIs: vi.fn(),
  keepMissing: vi.fn(),
  confirmMissingDelete: vi.fn(),
  analyzeEntries: vi.fn(),
  previewBatch: vi.fn(),
  confirmBatch: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: () => getUser() } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => revalidatePath(p) }));
vi.mock("@/features/bank-sync/connections-repo", () => ({ createDbConnectionsRepo: () => ({}) }));
vi.mock("@/features/bank-sync/pluggy-client", () => ({ createPluggyClient: () => ({}) }));
vi.mock("@/features/bank-sync/run", () => ({ runSyncAll: vi.fn() }));
vi.mock("./resolve/link", () => ({ linkEntry: m.linkEntry, previewLink: m.previewLink }));
vi.mock("./resolve/create", () => ({ createFromEntry: m.createFromEntry }));
vi.mock("./resolve/transfer", () => ({ resolveTransfer: m.resolveTransfer }));
vi.mock("./resolve/pay-invoice", () => ({ resolvePayInvoice: m.resolvePayInvoice }));
vi.mock("./resolve/simple", () => ({
  ignoreEntry: m.ignoreEntry,
  applyChange: m.applyChange,
  keepAsIs: m.keepAsIs,
  keepMissing: m.keepMissing,
  confirmMissingDelete: m.confirmMissingDelete,
}));
vi.mock("./analyze", () => ({ analyzeEntries: m.analyzeEntries }));
vi.mock("./batch", () => ({ previewBatch: m.previewBatch, confirmBatch: m.confirmBatch }));

import * as actions from "./actions";

const U = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const E = "22222222-2222-4222-8222-222222222222";
const T = "33333333-3333-4333-8333-333333333333";
const CAT = "44444444-4444-4444-8444-444444444444";

const calls: [string, () => Promise<unknown>, keyof typeof m][] = [
  ["linkAction", () => actions.linkAction({ entryId: E, transactionId: T }), "linkEntry"],
  [
    "previewLinkAction",
    () => actions.previewLinkAction({ entryId: E, transactionId: T }),
    "previewLink",
  ],
  [
    "createAction",
    () =>
      actions.createAction({
        entryId: E,
        name: "Café",
        categories: [{ categoryId: CAT, amountCents: 100 }],
      }),
    "createFromEntry",
  ],
  ["transferAction", () => actions.transferAction({ entryId: E }), "resolveTransfer"],
  [
    "payInvoiceEntryAction",
    () => actions.payInvoiceEntryAction({ entryId: E, invoiceId: T }),
    "resolvePayInvoice",
  ],
  ["ignoreAction", () => actions.ignoreAction({ entryId: E }), "ignoreEntry"],
  ["applyChangeAction", () => actions.applyChangeAction({ entryId: E }), "applyChange"],
  ["keepAsIsAction", () => actions.keepAsIsAction({ entryId: E }), "keepAsIs"],
  [
    "confirmMissingDeleteAction",
    () => actions.confirmMissingDeleteAction({ entryId: E }),
    "confirmMissingDelete",
  ],
  ["keepMissingAction", () => actions.keepMissingAction({ entryId: E }), "keepMissing"],
  ["reanalyzeAction", () => actions.reanalyzeAction({ entryId: E }), "analyzeEntries"],
  ["previewBatchAction", () => actions.previewBatchAction(), "previewBatch"],
  [
    "confirmBatchAction",
    () => actions.confirmBatchAction({ entryIds: [E], expected: { count: 1, totalCents: 100 } }),
    "confirmBatch",
  ],
];

const calledAny = () => Object.values(m).some((f) => f.mock.calls.length > 0);

beforeEach(() => {
  vi.clearAllMocks();
  for (const f of Object.values(m)) f.mockResolvedValue({ ok: true, data: undefined });
  m.previewLink.mockResolvedValue({
    diff: {},
    risk: { needsConfirm: false, message: null },
    needsSplitAdjust: false,
  });
  m.previewBatch.mockResolvedValue({ count: 0, totalCents: 0, items: [] });
  process.env.PLUGGY_CLIENT_ID = "id";
  process.env.PLUGGY_CLIENT_SECRET = "secret";
  process.env.PLUGGY_ALLOWED_USER_ID = U;
  getUser.mockResolvedValue({ data: { user: { id: U } } });
});

describe("guarda das ações da caixa", () => {
  it.each(calls)("%s sem sessão devolve erro e não chama o resolvedor", async (_n, call) => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect(await call()).toMatchObject({ ok: false });
    expect(calledAny()).toBe(false);
  });

  it.each(calls)("%s sem isPluggyUser devolve erro e não chama o resolvedor", async (_n, call) => {
    getUser.mockResolvedValue({ data: { user: { id: OTHER } } });
    expect(await call()).toMatchObject({ ok: false });
    expect(calledAny()).toBe(false);
  });

  it.each(calls)(
    "%s com sessão válida chama o resolvedor com o userId da sessão",
    async (_n, call, fn) => {
      expect(await call()).toMatchObject({ ok: true });
      expect(m[fn].mock.calls[0]![0]).toBe(U);
    },
  );

  it("entryId que não é uuid: erro e nenhum resolvedor", async () => {
    expect(await actions.keepAsIsAction({ entryId: "abc" })).toMatchObject({ ok: false });
    expect(await actions.linkAction({ entryId: "abc", transactionId: T })).toMatchObject({
      ok: false,
    });
    expect(calledAny()).toBe(false);
  });

  it("userId vindo do corpo é ignorado: o resolvedor recebe o da sessão", async () => {
    await actions.keepAsIsAction({ entryId: E, userId: OTHER });
    expect(m.keepAsIs).toHaveBeenCalledWith(U, E);
  });

  it("não aceita enum fora da lista em installments", async () => {
    const r = await actions.createAction({
      entryId: E,
      name: "x",
      categories: [{ categoryId: CAT, amountCents: 1 }],
      installments: "todas",
    });
    expect(r.ok).toBe(false);
    expect(m.createFromEntry).not.toHaveBeenCalled();
  });

  it("revalida importar, extrato e cartões depois de resolver", async () => {
    await actions.ignoreAction({ entryId: E });
    expect(revalidatePath.mock.calls.map((c) => c[0])).toEqual([
      "/importar",
      "/extrato",
      "/cartoes",
    ]);
  });

  it("não revalida quando o resolvedor falha", async () => {
    m.keepAsIs.mockResolvedValue({ ok: false, error: "x" });
    await actions.keepAsIsAction({ entryId: E });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("exceção do resolvedor vira erro genérico, sem vazar detalhes", async () => {
    m.keepAsIs.mockRejectedValue(new Error("select * from bank_entries raw={...}"));
    const r = await actions.keepAsIsAction({ entryId: E });
    expect(r).toEqual({ ok: false, error: "Não foi possível concluir a ação" });
  });

  it("nenhuma ação devolve `raw` (a prévia só leva diff, risco e aviso de divisões)", async () => {
    const r = await actions.previewLinkAction({ entryId: E, transactionId: T });
    expect(JSON.stringify(r)).not.toContain("raw");
    expect(r).toEqual({
      ok: true,
      data: { diff: {}, risk: { needsConfirm: false, message: null }, needsSplitAdjust: false },
    });
  });
});
