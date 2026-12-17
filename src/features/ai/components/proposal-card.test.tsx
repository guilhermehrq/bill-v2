import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatProposalPayload } from "../domains/types";

const applyChatProposalAction = vi.fn();
const rejectChatProposalAction = vi.fn();
vi.mock("../actions", () => ({
  applyChatProposalAction: (...a: unknown[]) => applyChatProposalAction(...a),
  rejectChatProposalAction: (...a: unknown[]) => rejectChatProposalAction(...a),
}));

import { ProposalCard } from "./proposal-card";

const item = (
  id: string,
  risk: "normal" | "alert" = "normal",
  action: "update" | "delete" = "update",
) => ({
  id,
  domain: "invoice" as const,
  action,
  title: `Alterar ${id}`,
  lines: [`Mercado ${id} R$ 10,00 → R$ 15,00`],
  reason: "valor errado",
  risk,
  riskLabel: risk === "alert" ? "Fatura paga" : null,
  op: {},
  before: null,
});

const proposal = (items = [item("n1"), item("a1", "alert")]): ChatProposalPayload => ({
  kind: "chat",
  title: "Ajustes na fatura",
  items,
  notes: ["Operação x descartada"],
  footer: "Fatura vai de R$ 10,00 para R$ 15,00",
});

const renderCard = (p = proposal(), onDecision = vi.fn()) => {
  render(<ProposalCard proposalId="p1" proposal={p} onDecision={onDecision} />);
  return onDecision;
};

describe("ProposalCard", () => {
  beforeEach(() => {
    applyChatProposalAction.mockReset();
    rejectChatProposalAction.mockReset();
    applyChatProposalAction.mockResolvedValue({ ok: true, results: [] });
    rejectChatProposalAction.mockResolvedValue({ ok: true });
  });
  afterEach(() => cleanup());

  it("item normal vem marcado, item de risco vem desmarcado com selo e rodapé aparece", () => {
    renderCard();
    expect(screen.getByLabelText("Selecionar n1")).toBeChecked();
    expect(screen.getByLabelText("Selecionar a1")).not.toBeChecked();
    expect(screen.getByText("Fatura paga")).toBeInTheDocument();
    expect(screen.getByText(/Fatura vai de R\$\s*10,00 para R\$\s*15,00/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aprovar (1)" })).toBeEnabled();
  });

  it("item de risco só entra com o segundo aceite e vai com confirmRisk true", async () => {
    applyChatProposalAction.mockResolvedValue({
      ok: true,
      results: [
        { itemId: "n1", ok: true },
        { itemId: "a1", ok: true },
      ],
    });
    renderCard();
    expect(screen.getByLabelText("Selecionar a1")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Confirmar risco a1"));
    fireEvent.click(screen.getByLabelText("Selecionar a1"));
    fireEvent.click(screen.getByRole("button", { name: "Aprovar (2)" }));
    await waitFor(() => expect(applyChatProposalAction).toHaveBeenCalledTimes(1));
    expect(applyChatProposalAction).toHaveBeenCalledWith("p1", [
      { itemId: "n1", confirmRisk: false },
      { itemId: "a1", confirmRisk: true },
    ]);
  });

  it("Aprovar manda só os marcados, trava os botões até a resposta e ignora o segundo clique", async () => {
    let resolve!: (v: unknown) => void;
    applyChatProposalAction.mockReturnValue(new Promise((r) => (resolve = r)));
    renderCard();
    const approve = screen.getByRole("button", { name: "Aprovar (1)" });
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(applyChatProposalAction).toHaveBeenCalledTimes(1);
    expect(applyChatProposalAction).toHaveBeenCalledWith("p1", [
      { itemId: "n1", confirmRisk: false },
    ]);
    expect(approve).toBeDisabled();
    expect(screen.getByRole("button", { name: "Recusar" })).toBeDisabled();
    resolve({ ok: true, results: [{ itemId: "n1", ok: true }] });
    await waitFor(() => expect(screen.getByText("Aplicado")).toBeInTheDocument());
  });

  it("Aprovar chama onDecision com os totais e deixa o cartão somente leitura", async () => {
    applyChatProposalAction.mockResolvedValue({ ok: true, results: [{ itemId: "n1", ok: true }] });
    const onDecision = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Aprovar (1)" }));
    await waitFor(() => expect(onDecision).toHaveBeenCalledTimes(1));
    expect(onDecision).toHaveBeenCalledWith({
      kind: "approved",
      applied: 1,
      failed: 0,
      errors: [],
    });
    expect(screen.queryByRole("button", { name: /Aprovar/ })).not.toBeInTheDocument();
  });

  it("item que falhou mostra o motivo e conta como falha", async () => {
    applyChatProposalAction.mockResolvedValue({
      ok: true,
      results: [{ itemId: "n1", ok: false, error: "O lançamento mudou desde a análise" }],
    });
    const onDecision = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Aprovar (1)" }));
    await waitFor(() => expect(onDecision).toHaveBeenCalled());
    expect(screen.getByText("O lançamento mudou desde a análise")).toBeInTheDocument();
    expect(onDecision).toHaveBeenCalledWith({
      kind: "approved",
      applied: 0,
      failed: 1,
      errors: ["O lançamento mudou desde a análise"],
    });
  });

  it("Recusar chama rejectChatProposalAction e onDecision rejected", async () => {
    const onDecision = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    await waitFor(() => expect(onDecision).toHaveBeenCalled());
    expect(rejectChatProposalAction).toHaveBeenCalledWith("p1");
    expect(onDecision).toHaveBeenCalledWith({
      kind: "rejected",
      applied: 0,
      failed: 0,
      errors: [],
    });
    expect(screen.getByText("Recusada")).toBeInTheDocument();
    expect(applyChatProposalAction).not.toHaveBeenCalled();
  });

  it("proposta expirada mostra a mensagem em vez de 'Aplicado' e não decide", async () => {
    applyChatProposalAction.mockResolvedValue({
      ok: false,
      error: "Proposta expirada ou recusada",
    });
    const onDecision = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Aprovar (1)" }));
    await waitFor(() =>
      expect(screen.getByText("Proposta expirada ou recusada")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Aplicado")).not.toBeInTheDocument();
    expect(onDecision).not.toHaveBeenCalled();
  });

  it("apagar começa desmarcado mesmo sendo normal", () => {
    renderCard(proposal([item("d1", "normal", "delete"), item("n1")]));
    expect(screen.getByLabelText("Selecionar d1")).not.toBeChecked();
    expect(screen.getByLabelText("Selecionar n1")).toBeChecked();
    expect(screen.getByRole("button", { name: "Aprovar (1)" })).toBeEnabled();
  });

  it("decisão já tomada (guardada fora do cartão) volta somente leitura ao remontar", () => {
    render(
      <ProposalCard
        proposalId="p1"
        proposal={proposal()}
        settled={{ kind: "approved", results: [{ itemId: "n1", ok: true }] }}
        onDecision={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Aprovar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recusar" })).not.toBeInTheDocument();
    expect(screen.getByText("Aplicado")).toBeInTheDocument();
  });

  it("recusa guardada também volta somente leitura", () => {
    render(
      <ProposalCard
        proposalId="p1"
        proposal={proposal()}
        settled={{ kind: "rejected" }}
        onDecision={vi.fn()}
      />,
    );
    expect(screen.getByText("Recusada")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recusar" })).not.toBeInTheDocument();
  });

  it("ao decidir avisa quem guarda o estado", async () => {
    const onSettled = vi.fn();
    render(
      <ProposalCard
        proposalId="p1"
        proposal={proposal()}
        onSettled={onSettled}
        onDecision={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    await waitFor(() => expect(onSettled).toHaveBeenCalledWith({ kind: "rejected" }));
  });

  it("falha de rede na ação mostra erro e destrava os botões", async () => {
    applyChatProposalAction.mockRejectedValue(new Error("network"));
    const onDecision = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Aprovar (1)" }));
    await waitFor(() => expect(screen.getByText(/Não foi possível concluir/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Aprovar (1)" })).toBeEnabled();
    expect(onDecision).not.toHaveBeenCalled();
  });
});
