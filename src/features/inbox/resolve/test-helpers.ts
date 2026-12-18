// Apoio aos testes dos resolvers: fake em memória de `ResolveStore` e fábricas de linhas.
import { vi } from "vitest";
import type { BankEntryRow } from "@/db/schema";
import type {
  CardInfo,
  CategoryInfo,
  EntryStatus,
  InvoiceInfo,
  ResolveDeps,
  ResolveStore,
  TxRow,
} from "./context";

export const U = "11111111-1111-4111-8111-111111111111";
export const OTHER = "99999999-9999-4999-8999-999999999999";
export const ACC = "22222222-2222-4222-8222-222222222222";
export const ACC2 = "22222222-2222-4222-8222-222222222223";
export const CARD = "33333333-3333-4333-8333-333333333333";
export const CAT = "44444444-4444-4444-8444-444444444444";

export function entry(over: Partial<BankEntryRow> = {}): BankEntryRow {
  return {
    id: "e1",
    userId: U,
    connectionId: "conn1",
    mappingId: "map1",
    externalId: "ext-1",
    providerId: null,
    fingerprint: "fp",
    accountId: ACC,
    creditCardId: null,
    date: "2026-12-10",
    purchaseDate: null,
    effectiveDate: "2026-12-10",
    amountCents: 5000,
    direction: "out",
    descriptionRaw: "MERCADO X",
    merchantKey: "mercado x",
    installmentNumber: null,
    installmentTotal: null,
    bankStatus: "POSTED",
    raw: {},
    status: "pending",
    suggestion: null,
    resolvedTransactionId: null,
    resolvedAt: null,
    resolution: null,
    pairEntryId: null,
    changeBefore: null,
    changeAfter: null,
    previousStatus: null,
    firstSeenAt: new Date(0),
    lastSeenAt: new Date(0),
    missingCount: 0,
    lastPayloadHash: "h",
    supersededById: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  } as BankEntryRow;
}

export function tx(over: Partial<TxRow> = {}): TxRow {
  return {
    id: "t1",
    type: "expense",
    date: "2026-12-10",
    amountCents: 5000,
    accountId: ACC,
    creditCardId: null,
    invoiceId: null,
    sourceExternalId: null,
    isPaid: false,
    installmentNumber: null,
    installmentTotal: null,
    transferPairId: null,
    transferDirection: null,
    ...over,
  };
}

export function makeFake(init: {
  entries?: BankEntryRow[];
  txs?: Record<string, TxRow>; // por userId:id
  txUser?: string;
  cutoff?: string | null;
  importId?: string | null;
  splits?: Record<string, number>;
  card?: CardInfo | null;
  invoices?: (Omit<InvoiceInfo, "cardId"> & { cardId?: string })[];
  openInvoices?: (Omit<InvoiceInfo, "cardId"> & { cardId?: string })[];
  categories?: CategoryInfo[];
  accounts?: string[];
  manualPaymentId?: string | null;
}) {
  const withCard = (i: Omit<InvoiceInfo, "cardId"> & { cardId?: string }): InvoiceInfo => ({
    cardId: CARD,
    ...i,
  });
  const entries = new Map((init.entries ?? []).map((e) => [e.id, { ...e }]));
  const txs = init.txs ?? {};
  const invoices = (init.invoices ?? []).map(withCard);
  const open = init.openInvoices ? init.openInvoices.map(withCard) : invoices;
  const cats = init.categories ?? [{ id: CAT, type: "expense" as const }];
  const store: ResolveStore = {
    async claimEntry(userId, id, from) {
      const e = entries.get(id);
      if (!e || e.userId !== userId || e.status !== from) return null;
      e.status = "resolving";
      return { ...e };
    },
    async releaseEntry(userId, id, to: EntryStatus) {
      const e = entries.get(id);
      if (e && e.userId === userId && e.status === "resolving") e.status = to;
    },
    async getEntry(userId, id) {
      const e = entries.get(id);
      return e && e.userId === userId ? { ...e } : null;
    },
    async updateEntry(userId, id, patch) {
      const e = entries.get(id);
      if (e && e.userId === userId) Object.assign(e, patch);
    },
    async getCutoff() {
      return init.cutoff === undefined ? "2026-12-01" : init.cutoff;
    },
    async getImportId() {
      return init.importId === undefined ? "imp-1" : init.importId;
    },
    async getTransaction(userId, id) {
      return userId === (init.txUser ?? U) ? (txs[id] ?? null) : null;
    },
    async countSplits(_u, id) {
      return init.splits?.[id] ?? 1;
    },
    async getCard() {
      return init.card === undefined ? { closingDay: 25, dueDay: 5 } : init.card;
    },
    async getInvoiceById(_u, id) {
      return invoices.find((i) => i.id === id) ?? null;
    },
    async findInvoice(_u, _c, ref) {
      return invoices.find((i) => i.referenceMonth === ref) ?? null;
    },
    async getAccount(_u, id) {
      return (init.accounts ?? [ACC, ACC2]).includes(id) ? { id } : null;
    },
    async findManualInvoicePayment() {
      return init.manualPaymentId ?? null;
    },
    async listOpenInvoices() {
      return open;
    },
    async getCategories(_u, ids) {
      return cats.filter((c) => ids.includes(c.id));
    },
  };
  let rowSeq = 0;
  const deps: ResolveDeps & {
    updateTransaction: ReturnType<typeof vi.fn>;
    deleteTransaction: ReturnType<typeof vi.fn>;
    ensureInvoice: ReturnType<typeof vi.fn>;
    createTransaction: ReturnType<typeof vi.fn>;
    createInstallments: ReturnType<typeof vi.fn>;
    payInvoice: ReturnType<typeof vi.fn>;
    insertInstallmentRow: ReturnType<typeof vi.fn>;
    setPurchaseDate: ReturnType<typeof vi.fn>;
  } = {
    store,
    updateTransaction: vi.fn(async () => ({ ok: true as const, data: undefined })),
    deleteTransaction: vi.fn(async () => ({ ok: true as const, data: undefined })),
    ensureInvoice: vi.fn(async (_u: string, _c: string, ref: string) => `inv-${ref}`),
    createTransaction: vi.fn(async () => ({
      ok: true as const,
      data: { id: "new-1", ids: ["new-1"] },
    })),
    payInvoice: vi.fn(async () => ({
      ok: true as const,
      data: { ids: ["pay-1"], invoiceCardId: CARD },
    })),
    createInstallments: vi.fn(async (_u: string, p: { installmentTotal: number }) => ({
      ids: Array.from({ length: p.installmentTotal }, (_, i) => `p${i + 1}`),
    })),
    insertInstallmentRow: vi.fn(async () => `row-${++rowSeq}`),
    setPurchaseDate: vi.fn(async () => undefined),
  };
  return { deps, entries, store };
}
