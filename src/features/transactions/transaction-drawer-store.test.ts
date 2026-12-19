import { beforeEach, describe, expect, it } from "vitest";
import { useTransactionDrawer } from "./transaction-drawer-store";

beforeEach(() => useTransactionDrawer.setState({ open: false, editingId: null, defaults: {} }));

describe("transaction drawer store", () => {
  it("openCreate sem defaults mantém o comportamento atual", () => {
    useTransactionDrawer.getState().openCreate();
    expect(useTransactionDrawer.getState().open).toBe(true);
    expect(useTransactionDrawer.getState().editingId).toBeNull();
    expect(useTransactionDrawer.getState().defaults).toEqual({});
  });

  it("openCreate guarda os defaults vindos da caixa de entrada", () => {
    const defaults = {
      type: "expense" as const,
      cardId: "card-1",
      description: "Padaria",
      amountCents: 1234,
      date: "2026-12-10",
      categoryId: "cat-1",
      invoiceId: "inv-1",
      notes: "obs",
      bankEntryId: "entry-1",
    };
    useTransactionDrawer.getState().openCreate(defaults);
    expect(useTransactionDrawer.getState().defaults).toEqual(defaults);
  });

  it("close limpa os defaults (o bankEntryId não vaza para a próxima abertura)", () => {
    useTransactionDrawer.getState().openCreate({ bankEntryId: "entry-1", description: "x" });
    useTransactionDrawer.getState().close();
    expect(useTransactionDrawer.getState().open).toBe(false);
    expect(useTransactionDrawer.getState().defaults).toEqual({});
    useTransactionDrawer.getState().openCreate();
    expect(useTransactionDrawer.getState().defaults.bankEntryId).toBeUndefined();
  });

  it("openEdit não carrega defaults", () => {
    useTransactionDrawer.getState().openCreate({ bankEntryId: "entry-1" });
    useTransactionDrawer.getState().openEdit("tx-1");
    expect(useTransactionDrawer.getState().editingId).toBe("tx-1");
    expect(useTransactionDrawer.getState().defaults).toEqual({});
  });
});
