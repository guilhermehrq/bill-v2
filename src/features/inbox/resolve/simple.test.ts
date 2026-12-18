// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyChange, confirmMissingDelete, ignoreEntry, keepAsIs, keepMissing } from "./simple";
import { OTHER, U, entry, makeFake, tx } from "./test-helpers";

describe("ignoreEntry", () => {
  it("marca ignored com resolution e não toca em transações", async () => {
    const f = makeFake({ entries: [entry()] });
    expect(await ignoreEntry(U, "e1", undefined, f.deps)).toEqual({ ok: true, data: undefined });
    expect(f.entries.get("e1")).toMatchObject({
      status: "ignored",
      resolution: { kind: "ignore" },
    });
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
    expect(f.deps.deleteTransaction).not.toHaveBeenCalled();
  });

  it("pairToo ignora também a entrada do par", async () => {
    const f = makeFake({
      entries: [entry({ pairEntryId: "e2" }), entry({ id: "e2", pairEntryId: "e1" })],
    });
    await ignoreEntry(U, "e1", { pairToo: true }, f.deps);
    expect(f.entries.get("e2")!.status).toBe("ignored");
  });

  it("sem pairToo deixa o par intacto", async () => {
    const f = makeFake({
      entries: [entry({ pairEntryId: "e2" }), entry({ id: "e2", pairEntryId: "e1" })],
    });
    await ignoreEntry(U, "e1", undefined, f.deps);
    expect(f.entries.get("e2")!.status).toBe("pending");
  });

  it("segunda chamada e outro usuário não resolvem de novo", async () => {
    const f = makeFake({ entries: [entry()] });
    expect((await ignoreEntry(OTHER, "e1", undefined, f.deps)).ok).toBe(false);
    expect((await ignoreEntry(U, "e1", undefined, f.deps)).ok).toBe(true);
    expect((await ignoreEntry(U, "e1", undefined, f.deps)).ok).toBe(false);
  });
});

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const changed = (over = {}) =>
  entry({
    status: "changed",
    previousStatus: "linked",
    resolvedTransactionId: "t1",
    changeBefore: { date: "2026-12-10", amountCents: 5000, descriptionRaw: "MERCADO X" },
    changeAfter: { date: "2026-12-11", amountCents: 5500, descriptionRaw: "MERCADO X LTDA" },
    ...over,
  });

describe("applyChange", () => {
  it("aplica o changeAfter na transação e a entrada volta a linked", async () => {
    const f = makeFake({ entries: [changed()], txs: { t1: tx({ isPaid: true }) } });
    const r = await applyChange(U, "e1", { confirmedRisk: false }, f.deps);
    expect(r.ok).toBe(true);
    expect(f.deps.updateTransaction.mock.calls[0]!.slice(0, 3)).toEqual([
      U,
      "t1",
      { amountCents: 5500, date: "2026-12-11" },
    ]);
    expect(f.entries.get("e1")).toMatchObject({
      status: "linked",
      amountCents: 5500,
      date: "2026-12-11",
      descriptionRaw: "MERCADO X LTDA",
      changeBefore: null,
      changeAfter: null,
    });
  });

  it("fatura paga sem confirmedRisk: erro e continua changed", async () => {
    const f = makeFake({
      entries: [changed({ accountId: null, creditCardId: "c", effectiveDate: "2026-12-10" })],
      txs: { t1: tx({ accountId: null, creditCardId: "c", invoiceId: "inv-a" }) },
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
    const r = await applyChange(U, "e1", { confirmedRisk: false }, f.deps);
    expect(r.ok).toBe(false);
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("changed");
  });

  it("transação dividida com valor novo: erro orientando o ajuste manual", async () => {
    const f = makeFake({ entries: [changed()], txs: { t1: tx() }, splits: { t1: 2 } });
    const r = await applyChange(U, "e1", { confirmedRisk: false }, f.deps);
    expect(r.ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("changed");
  });
});

describe("keepAsIs", () => {
  it("volta ao previousStatus sem tocar em transações", async () => {
    const f = makeFake({ entries: [changed({ previousStatus: "created" })] });
    expect((await keepAsIs(U, "e1", f.deps)).ok).toBe(true);
    expect(f.entries.get("e1")).toMatchObject({
      status: "created",
      changeBefore: null,
      changeAfter: null,
      previousStatus: null,
    });
    expect(f.deps.updateTransaction).not.toHaveBeenCalled();
    expect(f.deps.deleteTransaction).not.toHaveBeenCalled();
  });
});

describe("entradas sumidas", () => {
  const gone = () =>
    entry({
      status: "missing",
      previousStatus: "linked",
      resolvedTransactionId: "t1",
      missingCount: 2,
    });

  it("confirmMissingDelete apaga a transação uma vez e encerra a entrada", async () => {
    const f = makeFake({ entries: [gone()], txs: { t1: tx() } });
    expect((await confirmMissingDelete(U, "e1", f.deps)).ok).toBe(true);
    expect(f.deps.deleteTransaction).toHaveBeenCalledTimes(1);
    expect(f.deps.deleteTransaction).toHaveBeenCalledWith(U, "t1", "only");
    expect(f.entries.get("e1")!.status).toBe("ignored");
    expect((await confirmMissingDelete(U, "e1", f.deps)).ok).toBe(false);
    expect(f.deps.deleteTransaction).toHaveBeenCalledTimes(1);
  });

  it("falha ao apagar devolve a entrada a missing", async () => {
    const f = makeFake({ entries: [gone()], txs: { t1: tx() } });
    f.deps.deleteTransaction.mockResolvedValueOnce({ ok: false, error: "x" });
    expect((await confirmMissingDelete(U, "e1", f.deps)).ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("missing");
  });

  it("keepMissing não apaga nada e tira a entrada de 'sumiram'", async () => {
    const f = makeFake({ entries: [gone()], txs: { t1: tx() } });
    expect((await keepMissing(U, "e1", f.deps)).ok).toBe(true);
    expect(f.deps.deleteTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("ignored");
    expect(f.entries.get("e1")!.resolvedTransactionId).toBe("t1");
  });
});
