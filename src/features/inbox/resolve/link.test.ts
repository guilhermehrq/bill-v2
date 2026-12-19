// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { linkEntry, previewLink } from "./link";
import { claimEntry } from "./context";
import { ACC, CARD, CAT, OTHER, U, entry, makeFake, tx } from "./test-helpers";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const ok = { acceptDiff: false, confirmedRisk: false };

describe("claimEntry (duplo clique)", () => {
  it("a segunda chamada perde a corrida e recebe null", async () => {
    const { deps } = makeFake({ entries: [entry()] });
    expect(await claimEntry(U, "e1", "pending", deps)).not.toBeNull();
    expect(await claimEntry(U, "e1", "pending", deps)).toBeNull();
  });

  it("não reivindica entrada de outro usuário", async () => {
    const { deps } = makeFake({ entries: [entry()] });
    expect(await claimEntry(OTHER, "e1", "pending", deps)).toBeNull();
  });
});

describe("linkEntry", () => {
  it("dois cliques simultâneos atualizam a transação uma só vez", async () => {
    const f = makeFake({ entries: [entry()], txs: { t1: tx() } });
    const [a, b] = await Promise.all([
      linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps),
      linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(f.deps.updateTransaction).toHaveBeenCalledTimes(1);
  });

  it("mesmo valor e data: grava a origem, importId, isPaid e paidAt", async () => {
    const f = makeFake({ entries: [entry()], txs: { t1: tx() } });
    const r = await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps);
    expect(r).toEqual({ ok: true, data: { transactionId: "t1" } });
    expect(f.deps.updateTransaction).toHaveBeenCalledWith(
      U,
      "t1",
      { isPaid: true, date: "2026-12-10" },
      { sourceExternalId: "ext-1", importId: "imp-1" },
    );
    expect(f.entries.get("e1")).toMatchObject({
      status: "linked",
      resolvedTransactionId: "t1",
    });
  });

  it("transação já paga não manda isPaid", async () => {
    const f = makeFake({ entries: [entry()], txs: { t1: tx({ isPaid: true }) } });
    await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps);
    expect(f.deps.updateTransaction).toHaveBeenCalledWith(U, "t1", {}, expect.any(Object));
  });

  it("valor diferente sem acceptDiff: erro, nada muda e a entrada volta a pending", async () => {
    const f = makeFake({ entries: [entry({ amountCents: 5500 })], txs: { t1: tx() } });
    const r = await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps);
    expect(r.ok).toBe(false);
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("pending");
  });

  it("valor e data do banco passam a valer com acceptDiff", async () => {
    const f = makeFake({
      entries: [entry({ amountCents: 5500, date: "2026-12-11", effectiveDate: "2026-12-11" })],
      txs: { t1: tx() },
    });
    const r = await linkEntry(
      U,
      "e1",
      { transactionId: "t1", acceptDiff: true, confirmedRisk: false },
      f.deps,
    );
    expect(r.ok).toBe(true);
    expect(f.deps.updateTransaction).toHaveBeenCalledWith(
      U,
      "t1",
      { amountCents: 5500, date: "2026-12-11", isPaid: true },
      expect.any(Object),
    );
  });

  it("parcela 3/12 com data repetida: muda o valor e não a data do Bill", async () => {
    const f = makeFake({
      entries: [
        entry({
          accountId: null,
          creditCardId: CARD,
          amountCents: 12000,
          date: "2026-10-05", // o emissor repete a data da compra
          purchaseDate: "2026-10-05",
          effectiveDate: "2026-12-05",
          installmentNumber: 3,
          installmentTotal: 12,
        }),
      ],
      txs: {
        t1: tx({
          accountId: null,
          creditCardId: CARD,
          invoiceId: "inv-a",
          date: "2026-12-05",
          amountCents: 10000,
          installmentNumber: 3,
          installmentTotal: 12,
        }),
      },
      invoices: [
        {
          id: "inv-a",
          referenceMonth: "2027-01-01",
          totalCents: 50000,
          paidCents: 0,
          closingDay: 25,
        },
      ],
    });
    const r = await linkEntry(
      U,
      "e1",
      { transactionId: "t1", acceptDiff: true, confirmedRisk: false },
      f.deps,
    );
    expect(r.ok).toBe(true);
    const input = f.deps.updateTransaction.mock.calls[0]![2] as Record<string, unknown>;
    expect(input.amountCents).toBe(12000);
    expect(input).not.toHaveProperty("invoiceId");
    expect(input.date).toBe("2026-12-05"); // só paidAt (a mesma data do Bill)
  });

  it("cartão com mudança de data manda invoiceId explícito pela regra do banco", async () => {
    const f = makeFake({
      entries: [
        entry({
          accountId: null,
          creditCardId: CARD,
          date: "2026-12-25", // dia do fechamento: vai para a fatura seguinte
          effectiveDate: "2026-12-25",
        }),
      ],
      txs: {
        t1: tx({ accountId: null, creditCardId: CARD, invoiceId: "inv-dez", date: "2026-12-20" }),
      },
      invoices: [
        {
          id: "inv-dez",
          referenceMonth: "2026-12-01",
          totalCents: 9000,
          paidCents: 0,
          closingDay: 25,
        },
      ],
    });
    const r = await linkEntry(
      U,
      "e1",
      { transactionId: "t1", acceptDiff: true, confirmedRisk: false },
      f.deps,
    );
    expect(r.ok).toBe(true);
    expect(f.deps.ensureInvoice).toHaveBeenCalledWith(U, CARD, "2027-01-01", 25, 5);
    expect(f.deps.updateTransaction.mock.calls[0]![2]).toMatchObject({
      date: "2026-12-25",
      invoiceId: "inv-2027-01-01",
    });
  });

  it("fatura paga sem confirmedRisk: erro com a mensagem do efeito; com confirmedRisk passa", async () => {
    const mk = () =>
      makeFake({
        entries: [entry({ accountId: null, creditCardId: CARD, amountCents: 6000 })],
        txs: { t1: tx({ accountId: null, creditCardId: CARD, invoiceId: "inv-a" }) },
        invoices: [
          {
            id: "inv-a",
            referenceMonth: "2026-12-01",
            totalCents: 5000,
            paidCents: 5000,
            closingDay: 25,
          },
        ],
      });
    const a = mk();
    const r1 = await linkEntry(
      U,
      "e1",
      { transactionId: "t1", acceptDiff: true, confirmedRisk: false },
      a.deps,
    );
    expect(r1).toMatchObject({ ok: false });
    expect(r1.ok === false && r1.error).toMatch(/Fatura paga/);
    expect(a.deps.updateTransaction).not.toHaveBeenCalled();
    expect(a.entries.get("e1")!.status).toBe("pending");

    const b = mk();
    const r2 = await linkEntry(
      U,
      "e1",
      { transactionId: "t1", acceptDiff: true, confirmedRisk: true },
      b.deps,
    );
    expect(r2.ok).toBe(true);
  });

  it("várias divisões + valor novo exige splits que somem o novo valor", async () => {
    const mk = () =>
      makeFake({
        entries: [entry({ amountCents: 6000 })],
        txs: { t1: tx() },
        splits: { t1: 2 },
      });
    const base = { transactionId: "t1", acceptDiff: true, confirmedRisk: false };

    const a = mk();
    expect((await linkEntry(U, "e1", base, a.deps)).ok).toBe(false);

    const b = mk();
    const bad = await linkEntry(
      U,
      "e1",
      {
        ...base,
        splits: [
          { categoryId: CAT, amountCents: 1000 },
          { categoryId: null, amountCents: 1000 },
        ],
      },
      b.deps,
    );
    expect(bad.ok).toBe(false);
    expect(b.deps.updateTransaction).not.toHaveBeenCalled();

    const c = mk();
    const good = await linkEntry(
      U,
      "e1",
      {
        ...base,
        splits: [
          { categoryId: CAT, amountCents: 4000 },
          { categoryId: null, amountCents: 2000 },
        ],
      },
      c.deps,
    );
    expect(good.ok).toBe(true);
    expect(c.deps.updateTransaction.mock.calls[0]![2]).toMatchObject({
      amountCents: 6000,
      categories: [
        { categoryId: CAT, amountCents: 4000 },
        { categoryId: null, amountCents: 2000 },
      ],
    });
  });

  it("transação de outro usuário: erro e a entrada volta a pending", async () => {
    const f = makeFake({ entries: [entry()], txs: { t1: tx() }, txUser: OTHER });
    const r = await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps);
    expect(r.ok).toBe(false);
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("pending");
  });

  it("entrada anterior ao corte: erro", async () => {
    const f = makeFake({
      entries: [entry({ date: "2026-11-20", effectiveDate: "2026-11-20" })],
      txs: { t1: tx() },
    });
    const r = await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps);
    expect(r.ok).toBe(false);
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["já tem origem bancária", tx({ sourceExternalId: "x" })],
    ["destino diferente", tx({ accountId: "55555555-5555-4555-8555-555555555555" })],
    ["sentido diferente", tx({ type: "income" })],
  ])("recusa transação que %s", async (_n, t) => {
    const f = makeFake({ entries: [entry()], txs: { t1: t } });
    expect((await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps)).ok).toBe(false);
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
  });

  it("transferência vincula os dois lados, cada um com a sua origem", async () => {
    const f = makeFake({
      entries: [
        entry({ id: "e1", pairEntryId: "e2" }),
        entry({
          id: "e2",
          externalId: "ext-2",
          direction: "in",
          accountId: ACC,
          pairEntryId: "e1",
        }),
      ],
      txs: {
        t1: tx({ type: "transfer", transferDirection: "out", transferPairId: "t2" }),
        t2: tx({ id: "t2", type: "transfer", transferDirection: "in", transferPairId: "t1" }),
      },
    });
    const r = await linkEntry(U, "e1", { transactionId: "t1", ...ok }, f.deps);
    expect(r.ok).toBe(true);
    expect(f.deps.updateTransaction).toHaveBeenCalledTimes(2);
    expect(f.deps.updateTransaction.mock.calls[1]).toEqual([
      U,
      "t2",
      {},
      { sourceExternalId: "ext-2", importId: "imp-1" },
    ]);
    expect(f.entries.get("e2")).toMatchObject({ status: "linked", resolvedTransactionId: "t2" });
  });
});

describe("previewLink", () => {
  it("mostra a diferença, o risco e se precisa ajustar divisões, sem alterar nada", async () => {
    const f = makeFake({
      entries: [entry({ accountId: null, creditCardId: CARD, amountCents: 6000 })],
      txs: { t1: tx({ accountId: null, creditCardId: CARD, invoiceId: "inv-a" }) },
      splits: { t1: 2 },
      invoices: [
        {
          id: "inv-a",
          referenceMonth: "2026-12-01",
          totalCents: 5000,
          paidCents: 5000,
          closingDay: 25,
        },
      ],
    });
    const p = await previewLink(U, "e1", "t1", f.deps);
    expect(p.diff.amountCents).toEqual({ from: 5000, to: 6000 });
    expect(p.risk.needsConfirm).toBe(true);
    expect(p.risk.message).toMatch(/Fatura paga/);
    expect(p.needsSplitAdjust).toBe(true);
    expect(f.entries.get("e1")!.status).toBe("pending");
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
  });
});
