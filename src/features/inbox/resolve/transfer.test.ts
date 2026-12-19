// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveTransfer } from "./transfer";
import { ACC, ACC2, OTHER, U, entry, makeFake } from "./test-helpers";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const out = (over = {}) => entry({ id: "e1", pairEntryId: "e2", ...over });
const inn = (over = {}) =>
  entry({
    id: "e2",
    externalId: "ext-2",
    accountId: ACC2,
    direction: "in",
    date: "2026-12-11",
    effectiveDate: "2026-12-11",
    pairEntryId: "e1",
    ...over,
  });

function twoSides(f: ReturnType<typeof makeFake>) {
  f.deps.createTransaction.mockResolvedValue({
    ok: true,
    data: { id: "t-out", ids: ["t-out", "t-in"] },
  });
}

describe("resolveTransfer", () => {
  it("com par: cria uma transferência e resolve as duas entradas, cada uma com a sua origem", async () => {
    const f = makeFake({ entries: [out(), inn()] });
    twoSides(f);
    const r = await resolveTransfer(U, "e1", {}, f.deps);
    expect(r).toEqual({ ok: true, data: { transactionIds: ["t-out", "t-in"] } });
    expect(f.deps.createTransaction).toHaveBeenCalledTimes(1);
    expect(f.deps.createTransaction).toHaveBeenCalledWith(
      U,
      expect.objectContaining({
        type: "transfer",
        sourceAccountId: ACC,
        destinationAccountId: ACC2,
        amountCents: 5000,
        date: "2026-12-10",
      }),
      { sourceExternalId: "ext-1", pairSourceExternalId: "ext-2", importId: "imp-1" },
    );
    expect(f.entries.get("e1")).toMatchObject({
      status: "created",
      resolvedTransactionId: "t-out",
    });
    expect(f.entries.get("e2")).toMatchObject({ status: "created", resolvedTransactionId: "t-in" });
  });

  it("resolver pelo lado B funciona e liga cada entrada ao seu lado", async () => {
    const f = makeFake({ entries: [out(), inn()] });
    twoSides(f);
    expect((await resolveTransfer(U, "e2", {}, f.deps)).ok).toBe(true);
    expect(f.entries.get("e1")!.resolvedTransactionId).toBe("t-out");
    expect(f.entries.get("e2")!.resolvedTransactionId).toBe("t-in");
  });

  it("resolver o lado B depois do A já ter resolvido o par é erro e não cria nada", async () => {
    const f = makeFake({ entries: [out(), inn()] });
    twoSides(f);
    await resolveTransfer(U, "e1", {}, f.deps);
    const again = await resolveTransfer(U, "e2", {}, f.deps);
    expect(again.ok).toBe(false);
    expect(f.deps.createTransaction).toHaveBeenCalledTimes(1);
  });

  it("par que não casa (valor diferente) é erro e devolve as duas a pending", async () => {
    const f = makeFake({ entries: [out(), inn({ amountCents: 4000 })] });
    expect((await resolveTransfer(U, "e1", {}, f.deps)).ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("pending");
    expect(f.entries.get("e2")!.status).toBe("pending");
  });

  it("um lado só exige destinationAccountId", async () => {
    const f = makeFake({ entries: [out({ pairEntryId: null })] });
    expect((await resolveTransfer(U, "e1", {}, f.deps)).ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("pending");
  });

  it("um lado só, saída: o destino escolhido recebe e só o lado de origem leva a origem bancária", async () => {
    const f = makeFake({ entries: [out({ pairEntryId: null })] });
    twoSides(f);
    await resolveTransfer(U, "e1", { destinationAccountId: ACC2 }, f.deps);
    expect(f.deps.createTransaction).toHaveBeenCalledWith(
      U,
      expect.objectContaining({ sourceAccountId: ACC, destinationAccountId: ACC2 }),
      { sourceExternalId: "ext-1", importId: "imp-1" },
    );
    expect(f.entries.get("e1")!.resolvedTransactionId).toBe("t-out");
  });

  it("um lado só, entrada: a conta escolhida é a origem e o lado de destino leva a origem bancária", async () => {
    const f = makeFake({ entries: [inn({ pairEntryId: null })] });
    twoSides(f);
    await resolveTransfer(U, "e2", { destinationAccountId: ACC }, f.deps);
    expect(f.deps.createTransaction).toHaveBeenCalledWith(
      U,
      expect.objectContaining({ sourceAccountId: ACC, destinationAccountId: ACC2 }),
      { pairSourceExternalId: "ext-2", importId: "imp-1" },
    );
    expect(f.entries.get("e2")!.resolvedTransactionId).toBe("t-in");
  });

  it("conta de destino de outro usuário: erro", async () => {
    const f = makeFake({ entries: [out({ pairEntryId: null })], accounts: [ACC] });
    const r = await resolveTransfer(U, "e1", { destinationAccountId: ACC2 }, f.deps);
    expect(r.ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
  });

  it("destino igual à própria conta: erro", async () => {
    const f = makeFake({ entries: [out({ pairEntryId: null })] });
    expect((await resolveTransfer(U, "e1", { destinationAccountId: ACC }, f.deps)).ok).toBe(false);
  });

  it("entrada de outro usuário: perde o claim e não cria nada", async () => {
    const f = makeFake({ entries: [out(), inn()] });
    expect((await resolveTransfer(OTHER, "e1", {}, f.deps)).ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
  });

  it("falha do núcleo devolve as duas entradas a pending", async () => {
    const f = makeFake({ entries: [out(), inn()] });
    f.deps.createTransaction.mockResolvedValueOnce({ ok: false, error: "boom" });
    expect((await resolveTransfer(U, "e1", {}, f.deps)).ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("pending");
    expect(f.entries.get("e2")!.status).toBe("pending");
  });

  it("dois cliques simultâneos criam uma só transferência", async () => {
    const f = makeFake({ entries: [out(), inn()] });
    twoSides(f);
    const [a, b] = await Promise.all([
      resolveTransfer(U, "e1", {}, f.deps),
      resolveTransfer(U, "e1", {}, f.deps),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(f.deps.createTransaction).toHaveBeenCalledTimes(1);
  });

  it("entrada anterior ao corte: erro", async () => {
    const f = makeFake({
      entries: [out({ date: "2026-11-20", effectiveDate: "2026-11-20" }), inn()],
    });
    expect((await resolveTransfer(U, "e1", {}, f.deps)).ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
  });
});
