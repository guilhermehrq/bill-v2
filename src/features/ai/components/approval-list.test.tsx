import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisSummary } from "../analyze-invoice";
import type { StoredOperation } from "../schemas";

const applyProposalAction = vi.fn();
vi.mock("../actions", () => ({
  applyProposalAction: (...a: unknown[]) => applyProposalAction(...a),
}));

import { ApprovalList } from "./approval-list";

const UUID = "11111111-1111-4111-8111-111111111111";
const CAT = "66666666-6666-4666-8666-666666666666";
const base = { reason: "motivo", evidence: "evidência", before: null, effectCents: 0 };

const normalDelete = {
  ...base,
  id: "del1",
  type: "delete",
  transactionId: UUID,
  risk: "normal",
  riskLabel: null,
  before: { description: "Duplicado", amountCents: 4441 },
  effectCents: -4441,
} as unknown as StoredOperation;

const normalUpdate = {
  ...base,
  id: "upd2",
  type: "update",
  transactionId: UUID,
  changes: { description: "Novo nome" },
  risk: "normal",
  riskLabel: null,
  before: { description: "Antigo", amountCents: 100 },
  effectCents: 0,
} as unknown as StoredOperation;

const alertUpdate = {
  ...base,
  id: "upd1",
  type: "update",
  transactionId: UUID,
  changes: { amountCents: 5563 },
  risk: "alert",
  riskLabel: "Fatura paga",
  before: { description: "Loja", amountCents: 5562 },
  effectCents: 1,
} as unknown as StoredOperation;

const createNoCat = {
  ...base,
  id: "cre1",
  type: "create",
  fields: {
    description: "",
    amountCents: 3994,
    kind: "expense",
    date: "2026-11-05",
    invoiceId: UUID,
    categoryId: null,
  },
  risk: "normal",
  riskLabel: null,
  effectCents: 3994,
} as unknown as StoredOperation;

function summary(operations: StoredOperation[]): AnalysisSummary {
  return {
    appTotalCents: 100000,
    statementTotalCents: 95000,
    matchedCount: 10,
    operations,
    notes: [],
  };
}

const renderList = (ops: StoredOperation[]) =>
  render(
    <ApprovalList
      summary={summary(ops)}
      proposalId="p1"
      categoryOptions={[{ id: CAT, name: "Supermercado" }]}
      onApplied={vi.fn()}
    />,
  );

describe("ApprovalList", () => {
  beforeEach(() => {
    applyProposalAction.mockReset();
    applyProposalAction.mockResolvedValue({ ok: true, results: [] });
  });
  afterEach(() => cleanup());

  it("alterar normal vem marcada; apagar e alert vêm desmarcados; alert tem selo", () => {
    renderList([normalDelete, normalUpdate, alertUpdate]);
    expect(screen.getByLabelText("Selecionar upd2")).toBeChecked();
    expect(screen.getByLabelText("Selecionar del1")).not.toBeChecked();
    expect(screen.getByLabelText("Selecionar upd1")).not.toBeChecked();
    expect(screen.getByText("Fatura paga")).toBeInTheDocument();
  });

  it("alert só é aplicado com o segundo aceite marcado", async () => {
    renderList([alertUpdate]);
    fireEvent.click(screen.getByLabelText("Selecionar upd1"));
    // marcada, mas sem o aceite: nada a aplicar
    expect(screen.getByRole("button", { name: /aplicar selecionadas/i })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Confirmar risco upd1"));
    const btn = screen.getByRole("button", { name: /aplicar selecionadas/i });
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    await waitFor(() => expect(applyProposalAction).toHaveBeenCalled());
    expect(applyProposalAction.mock.calls[0]?.[1]).toEqual([
      { operationId: "upd1", confirmRisk: true },
    ]);
  });

  it("criar sem descrição/categoria fica desabilitada até preencher", () => {
    renderList([createNoCat]);
    expect(screen.getByLabelText("Selecionar cre1")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Descrição cre1"), { target: { value: "Uber (SP)" } });
    expect(screen.getByLabelText("Selecionar cre1")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Categoria cre1"), { target: { value: CAT } });
    expect(screen.getByLabelText("Selecionar cre1")).toBeEnabled();
  });

  it("aplica só as selecionadas e desabilita o botão até a resposta", async () => {
    let resolve!: (v: unknown) => void;
    applyProposalAction.mockReturnValue(new Promise((r) => (resolve = r)));
    renderList([normalDelete, alertUpdate]);
    fireEvent.click(screen.getByLabelText("Selecionar del1"));
    const btn = screen.getByRole("button", { name: /aplicar selecionadas/i });
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toBeDisabled());
    fireEvent.click(btn);
    expect(applyProposalAction).toHaveBeenCalledTimes(1);
    expect(applyProposalAction.mock.calls[0]?.[1]).toEqual([
      { operationId: "del1", confirmRisk: false },
    ]);
    resolve({ ok: true, results: [{ operationId: "del1", ok: true }] });
    await waitFor(() => expect(btn).toBeEnabled());
  });

  it("mostra o efeito no total da fatura", () => {
    renderList([normalDelete]);
    fireEvent.click(screen.getByLabelText("Selecionar del1"));
    expect(screen.getByText(/R\$\s*1\.000,00/)).toBeInTheDocument(); // app
    expect(screen.getByText(/R\$\s*955,59/)).toBeInTheDocument(); // 100000 - 4441
    expect(screen.getByText(/R\$\s*950,00/)).toBeInTheDocument(); // banco
  });

  it('sem total do banco não mostra o trecho "banco"', () => {
    render(
      <ApprovalList
        summary={{ ...summary([normalDelete]), statementTotalCents: null }}
        proposalId="p1"
        categoryOptions={[]}
        onApplied={vi.fn()}
      />,
    );
    expect(screen.queryByText(/banco/i)).not.toBeInTheDocument();
  });
});
