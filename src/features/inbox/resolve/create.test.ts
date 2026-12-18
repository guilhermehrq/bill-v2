// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createFromEntry } from "./create";
import { ACC, CARD, CAT, U, entry, makeFake, tx } from "./test-helpers";

beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => vi.useRealTimers());

const cats = [{ categoryId: CAT, amountCents: 5000 }];
const base = { name: "Café", categories: cats, confirmedRisk: false };
const cardEntry = (over = {}) => entry({ accountId: null, creditCardId: CARD, ...over });

describe("createFromEntry — conta e cartão", () => {
  it("despesa em conta: grava origem e importId e marca a entrada como created", async () => {
    const f = makeFake({ entries: [entry()] });
    const r = await createFromEntry(U, "e1", base, f.deps);
    expect(r).toMatchObject({ ok: true, data: { transactionIds: ["new-1"] } });
    expect(f.deps.createTransaction).toHaveBeenCalledWith(
      U,
      expect.objectContaining({
        type: "expense",
        accountId: ACC,
        amountCents: 5000,
        description: "Café",
        date: "2026-12-10",
        categories: cats,
      }),
      expect.objectContaining({ sourceExternalId: "ext-1", importId: "imp-1" }),
    );
    expect(f.entries.get("e1")).toMatchObject({
      status: "created",
      resolvedTransactionId: "new-1",
    });
  });

  it("cartão: manda invoiceId explícito (regra do banco), nunca deixa o trigger decidir", async () => {
    const f = makeFake({ entries: [cardEntry()] });
    await createFromEntry(U, "e1", base, f.deps);
    expect(f.deps.ensureInvoice).toHaveBeenCalledWith(U, CARD, "2026-12-01", 25, 5);
    const [, input, extra] = f.deps.createTransaction.mock.calls[0]!;
    expect(input.invoiceId).toBe("inv-2026-12-01");
    expect(extra.invoiceId).toBe("inv-2026-12-01");
  });

  it("compra no dia do fechamento vai para a fatura seguinte", async () => {
    const f = makeFake({
      entries: [cardEntry({ date: "2026-12-25", effectiveDate: "2026-12-25" })],
    });
    await createFromEntry(U, "e1", base, f.deps);
    expect(f.deps.ensureInvoice).toHaveBeenCalledWith(U, CARD, "2027-01-01", 25, 5);
  });

  it("fatura paga sem confirmedRisk: erro; com confirmedRisk usa a fatura existente", async () => {
    const paid = {
      id: "inv-a",
      referenceMonth: "2026-12-01",
      totalCents: 5000,
      paidCents: 5000,
      closingDay: 25,
    };
    const a = makeFake({ entries: [cardEntry()], invoices: [paid] });
    const r = await createFromEntry(U, "e1", base, a.deps);
    expect(r.ok === false && r.error).toMatch(/Fatura paga/);
    expect(a.deps.createTransaction).not.toHaveBeenCalled();
    expect(a.entries.get("e1")!.status).toBe("pending");

    const b = makeFake({ entries: [cardEntry()], invoices: [paid] });
    expect((await createFromEntry(U, "e1", { ...base, confirmedRisk: true }, b.deps)).ok).toBe(
      true,
    );
    expect(b.deps.createTransaction.mock.calls[0]![2].invoiceId).toBe("inv-a");
  });

  it("moveToNextOpenInvoice usa a fatura aberta seguinte", async () => {
    const mk = (ref: string) => ({
      id: `inv-${ref}`,
      referenceMonth: ref,
      totalCents: 0,
      paidCents: 0,
      closingDay: 25,
    });
    const f = makeFake({
      entries: [cardEntry()],
      openInvoices: [mk("2026-12-01"), mk("2027-01-01"), mk("2027-02-01")],
    });
    await createFromEntry(U, "e1", { ...base, moveToNextOpenInvoice: true }, f.deps);
    expect(f.deps.createTransaction.mock.calls[0]![2].invoiceId).toBe("inv-2027-01-01");
  });

  it("fatura escolhida pelo usuário precisa ser do mesmo cartão", async () => {
    const inv = {
      id: "inv-x",
      referenceMonth: "2027-02-01",
      totalCents: 0,
      paidCents: 0,
      closingDay: 25,
    };
    const ok = makeFake({ entries: [cardEntry()], invoices: [inv] });
    await createFromEntry(U, "e1", { ...base, invoiceId: "inv-x" }, ok.deps);
    expect(ok.deps.createTransaction.mock.calls[0]![2].invoiceId).toBe("inv-x");

    const bad = makeFake({
      entries: [cardEntry()],
      invoices: [{ ...inv, cardId: "77777777-7777-4777-8777-777777777777" }],
    });
    expect((await createFromEntry(U, "e1", { ...base, invoiceId: "inv-x" }, bad.deps)).ok).toBe(
      false,
    );
    expect(bad.deps.createTransaction).not.toHaveBeenCalled();
  });

  it("entrada 'in' no cartão cria receita (estorno)", async () => {
    const f = makeFake({
      entries: [cardEntry({ direction: "in" })],
      categories: [{ id: CAT, type: "income" }],
    });
    await createFromEntry(U, "e1", base, f.deps);
    expect(f.deps.createTransaction.mock.calls[0]![1]).toMatchObject({
      type: "income",
      creditCardId: CARD,
    });
  });
});

describe("createFromEntry — aprendizado (learned)", () => {
  const sugg = (over = {}) => ({
    action: "create",
    confidence: "high",
    candidates: [],
    name: "Café",
    categoryId: CAT,
    origin: "regra",
    ...over,
  });

  it("devolve merchantKey, nome e categoria finais; changed=false quando seguem a sugestão", async () => {
    const f = makeFake({ entries: [entry({ suggestion: sugg() })] });
    const r = await createFromEntry(U, "e1", base, f.deps);
    expect(r).toMatchObject({
      ok: true,
      data: {
        learned: { merchantKey: "mercado x", name: "Café", categoryId: CAT, changed: false },
      },
    });
  });

  it("changed=true quando o usuário muda o nome", async () => {
    const f = makeFake({ entries: [entry({ suggestion: sugg() })] });
    const r = await createFromEntry(U, "e1", { ...base, name: "Cafeteria" }, f.deps);
    expect(r).toMatchObject({ ok: true, data: { learned: { name: "Cafeteria", changed: true } } });
  });

  it("changed=true quando o usuário muda a categoria", async () => {
    const other = "66666666-6666-4666-8666-666666666666";
    const f = makeFake({
      entries: [entry({ suggestion: sugg() })],
      categories: [
        { id: CAT, type: "expense" },
        { id: other, type: "expense" },
      ],
    });
    const r = await createFromEntry(
      U,
      "e1",
      { ...base, categories: [{ categoryId: other, amountCents: 5000 }] },
      f.deps,
    );
    expect(r).toMatchObject({ ok: true, data: { learned: { categoryId: other, changed: true } } });
  });

  it("sem sugestão gravada, não há o que oferecer", async () => {
    const f = makeFake({ entries: [entry()] });
    const r = await createFromEntry(U, "e1", base, f.deps);
    expect(r).toMatchObject({ ok: true, data: { learned: { changed: false } } });
  });
});

describe("createFromEntry — validações", () => {
  it.each([
    ["categoria de despesa numa entrada 'in'", { direction: "in" as const }, base],
    [
      "divisões que não somam",
      {},
      { ...base, categories: [{ categoryId: CAT, amountCents: 4000 }] },
    ],
    [
      "categoria de outro usuário",
      {},
      {
        ...base,
        categories: [{ categoryId: "88888888-8888-4888-8888-888888888888", amountCents: 5000 }],
      },
    ],
    ["entrada anterior ao corte", { date: "2026-11-20", effectiveDate: "2026-11-20" }, base],
  ])("recusa: %s", async (_n, over, params) => {
    const f = makeFake({ entries: [entry(over)] });
    const r = await createFromEntry(U, "e1", params, f.deps);
    expect(r.ok).toBe(false);
    expect(f.deps.createTransaction).not.toHaveBeenCalled();
    expect(f.entries.get("e1")!.status).toBe("pending");
  });

  it("duas chamadas simultâneas criam uma só vez", async () => {
    const f = makeFake({ entries: [entry()] });
    const [a, b] = await Promise.all([
      createFromEntry(U, "e1", base, f.deps),
      createFromEntry(U, "e1", base, f.deps),
    ]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(f.deps.createTransaction).toHaveBeenCalledTimes(1);
  });

  it("falha do núcleo devolve a entrada a pending", async () => {
    const f = makeFake({ entries: [entry()] });
    f.deps.createTransaction.mockResolvedValueOnce({ ok: false, error: "boom" });
    expect((await createFromEntry(U, "e1", base, f.deps)).ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("pending");
  });
});

describe("createFromEntry — compra parcelada", () => {
  const per = [{ categoryId: CAT, amountCents: 10000 }];

  it("1/6 com 'all': cria 6 parcelas e só a primeira leva a origem bancária", async () => {
    const f = makeFake({
      entries: [
        cardEntry({
          amountCents: 10000,
          installmentNumber: 1,
          installmentTotal: 6,
          purchaseDate: "2026-12-10",
        }),
      ],
    });
    const r = await createFromEntry(
      U,
      "e1",
      { ...base, categories: per, installments: "all" },
      f.deps,
    );
    expect(r).toMatchObject({
      ok: true,
      data: { transactionIds: ["p1", "p2", "p3", "p4", "p5", "p6"] },
    });
    expect(f.deps.createInstallments).toHaveBeenCalledTimes(1);
    expect(f.deps.createInstallments).toHaveBeenCalledWith(
      U,
      expect.objectContaining({
        creditCardId: CARD,
        installmentTotal: 6,
        invoiceId: "inv-2026-12-01",
        amountCents: 60000,
        categories: [{ categoryId: CAT, amountCents: 60000 }],
        date: "2026-12-10",
        description: "Café",
      }),
      { sourceExternalId: "ext-1", importId: "imp-1" },
    );
    expect(f.entries.get("e1")).toMatchObject({ status: "created", resolvedTransactionId: "p1" });
  });

  const k3 = () =>
    cardEntry({
      amountCents: 10000,
      date: "2026-08-05", // o emissor repete a data da compra
      purchaseDate: "2026-08-05",
      effectiveDate: "2026-10-05",
      installmentNumber: 3,
      installmentTotal: 6,
    });

  it("3/6 com 'thisAndRest': insere a 3ª, corrige purchase_date, depois insere 4ª a 6ª", async () => {
    const f = makeFake({ entries: [k3()], cutoff: "2026-08-01" });
    const order: string[] = [];
    let n = 0;
    f.deps.insertInstallmentRow.mockImplementation(
      async (_u: string, row: { installmentNumber: number }) => {
        order.push(`insert:${row.installmentNumber}`);
        return `row-${++n}`;
      },
    );
    f.deps.setPurchaseDate.mockImplementation(async (_u: string, id: string, d: string) => {
      order.push(`purchase:${id}:${d}`);
    });
    const r = await createFromEntry(
      U,
      "e1",
      { ...base, categories: per, installments: "thisAndRest" },
      f.deps,
    );
    expect(order).toEqual([
      "insert:3",
      "purchase:row-1:2026-08-05",
      "insert:4",
      "insert:5",
      "insert:6",
    ]);
    expect(r).toMatchObject({
      ok: true,
      data: { transactionIds: ["row-1", "row-2", "row-3", "row-4"] },
    });
    const calls = f.deps.insertInstallmentRow.mock.calls;
    expect(calls[0]![1]).toMatchObject({
      description: "Café (3/6)",
      installmentNumber: 3,
      installmentTotal: 6,
      installmentOfId: null,
      date: "2026-10-05",
      invoiceId: "inv-2026-10-01",
      type: "expense",
    });
    expect(calls[0]![2]).toMatchObject({ sourceExternalId: "ext-1", importId: "imp-1" });
    expect(calls[1]![1]).toMatchObject({
      description: "Café (4/6)",
      installmentOfId: "row-1",
      date: "2026-11-05",
      invoiceId: "inv-2026-11-01",
    });
    expect(calls[3]![1]).toMatchObject({ installmentNumber: 6, date: "2027-01-05" });
    for (const c of calls.slice(1)) expect(c[2]?.sourceExternalId).toBeUndefined();
  });

  it("3/6 com 'this': cria só a 3ª e corrige purchase_date", async () => {
    const f = makeFake({ entries: [k3()], cutoff: "2026-08-01" });
    const r = await createFromEntry(
      U,
      "e1",
      { ...base, categories: per, installments: "this" },
      f.deps,
    );
    expect(r).toMatchObject({ ok: true, data: { transactionIds: ["row-1"] } });
    expect(f.deps.insertInstallmentRow).toHaveBeenCalledTimes(1);
    expect(f.deps.setPurchaseDate).toHaveBeenCalledWith(U, "row-1", "2026-08-05");
  });

  it("falha no meio: desfaz o que criou e devolve a entrada a pending", async () => {
    const f = makeFake({ entries: [k3()], cutoff: "2026-08-01" });
    let n = 0;
    f.deps.insertInstallmentRow.mockImplementation(async () => {
      n++;
      if (n === 3) throw new Error("falhou");
      return `row-${n}`;
    });
    const r = await createFromEntry(
      U,
      "e1",
      { ...base, categories: per, installments: "thisAndRest" },
      f.deps,
    );
    expect(r.ok).toBe(false);
    expect(f.entries.get("e1")!.status).toBe("pending");
    expect(f.entries.get("e1")!.resolvedTransactionId).toBeNull();
    expect(f.deps.deleteTransaction).toHaveBeenCalledTimes(1);
    expect(f.deps.deleteTransaction).toHaveBeenCalledWith(U, "row-1", "all");
  });
});

void tx;
