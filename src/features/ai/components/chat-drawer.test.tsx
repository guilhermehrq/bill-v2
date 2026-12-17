import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chat = {
  messages: [] as unknown[],
  status: "ready" as string,
  error: undefined as Error | undefined,
  sendMessage: vi.fn(),
  stop: vi.fn(),
};
const applyChatProposalAction = vi.fn();
const rejectChatProposalAction = vi.fn();

vi.mock("@ai-sdk/react", () => ({ useChat: () => chat }));
vi.mock("ai", () => ({ DefaultChatTransport: class {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../actions", () => ({
  applyProposalAction: vi.fn(),
  applyChatProposalAction: (...a: unknown[]) => applyChatProposalAction(...a),
  rejectChatProposalAction: (...a: unknown[]) => rejectChatProposalAction(...a),
}));
vi.mock("@/features/cards/invoice-actions", () => ({ listInvoicesAction: vi.fn() }));

import { ChatDrawer } from "./chat-drawer";

const proposal = {
  kind: "chat",
  title: "Ajustes na fatura",
  notes: [],
  footer: null,
  items: [
    {
      id: "n1",
      domain: "invoice",
      action: "delete",
      title: "Apagar",
      lines: ["Remover: Duplicado R$ 44,41"],
      reason: "duplicado",
      risk: "normal",
      riskLabel: null,
      op: {},
      before: null,
    },
  ],
};

const renderDrawer = (props: Partial<React.ComponentProps<typeof ChatDrawer>> = {}) =>
  render(
    <ChatDrawer
      aiEnabled
      billingEnabled
      cards={[{ id: "c1", name: "Itaú Black", color: null }]}
      categoryOptions={[]}
      {...props}
    />,
  );

const open = () => fireEvent.click(screen.getByRole("button", { name: "Assistente" }));

describe("ChatDrawer", () => {
  beforeEach(() => {
    chat.messages = [];
    chat.status = "ready";
    chat.error = undefined;
    chat.sendMessage.mockReset();
    chat.stop.mockReset();
    applyChatProposalAction.mockReset();
    rejectChatProposalAction.mockReset();
    rejectChatProposalAction.mockResolvedValue({ ok: true });
  });
  afterEach(() => cleanup());

  it("aiEnabled falso não renderiza nada", () => {
    const { container } = renderDrawer({ aiEnabled: false });
    expect(container).toBeEmptyDOMElement();
  });

  it("enviar chama sendMessage com o texto e limpa o campo", async () => {
    renderDrawer();
    open();
    const input = await screen.findByLabelText("Mensagem para o assistente");
    fireEvent.change(input, { target: { value: "quanto gastei?" } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
    expect(chat.sendMessage).toHaveBeenCalledWith({ text: "quanto gastei?" });
    await waitFor(() => expect(input).toHaveValue(""));
  });

  it("não envia texto vazio e limita o campo a 4000 caracteres", async () => {
    renderDrawer();
    open();
    const input = await screen.findByLabelText("Mensagem para o assistente");
    expect(input).toHaveAttribute("maxlength", "4000");
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
  });

  it("durante streaming desabilita o envio e oferece parar", async () => {
    chat.status = "streaming";
    renderDrawer();
    open();
    expect(await screen.findByRole("button", { name: "Enviar" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Parar" }));
    expect(chat.stop).toHaveBeenCalled();
  });

  it("parte tool-propor_fatura com saída ok renderiza o cartão de aprovação", async () => {
    chat.messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "text", text: "Proponho isto:" },
          {
            type: "tool-propor_fatura",
            state: "output-available",
            output: { ok: true, proposalId: "p1", proposal },
          },
        ],
      },
    ];
    renderDrawer();
    open();
    expect(await screen.findByText("Ajustes na fatura")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aprovar (1)" })).toBeInTheDocument();
  });

  it("decidir no cartão devolve uma mensagem de decisão ao chat", async () => {
    chat.messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [
          {
            type: "tool-propor_fatura",
            state: "output-available",
            output: { ok: true, proposalId: "p1", proposal },
          },
        ],
      },
    ];
    renderDrawer();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Recusar" }));
    await waitFor(() => expect(chat.sendMessage).toHaveBeenCalled());
    const arg = chat.sendMessage.mock.calls[0]?.[0] as { text: string; metadata: unknown };
    expect(arg.text).toMatch(/^❌/);
    expect(arg.metadata).toEqual({ kind: "decision" });
  });

  it("mensagem de decisão aparece como linha de status, não como balão de usuário", async () => {
    chat.messages = [
      {
        id: "u1",
        role: "user",
        metadata: { kind: "decision" },
        parts: [{ type: "text", text: "✅ Apliquei 1 de 1 itens." }],
      },
    ];
    renderDrawer();
    open();
    expect(await screen.findByRole("status")).toHaveTextContent("✅ Apliquei 1 de 1 itens.");
  });

  it("assistente sem nenhum texto ao terminar mostra a mensagem de falha", async () => {
    chat.messages = [
      {
        id: "a1",
        role: "assistant",
        parts: [{ type: "tool-buscarTransacoes", state: "output-available", output: {} }],
      },
    ];
    renderDrawer();
    open();
    expect(
      await screen.findByText("Não consegui concluir. Tente reformular o pedido."),
    ).toBeInTheDocument();
  });

  it("billingEnabled falso mostra o aviso e desabilita o envio", async () => {
    renderDrawer({ billingEnabled: false });
    open();
    expect(await screen.findByText(/modo de teste/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Mensagem para o assistente"), {
      target: { value: "oi" },
    });
    expect(screen.getByRole("button", { name: "Enviar" })).toBeDisabled();
  });

  it("erro da rota vira mensagem amigável por code", async () => {
    chat.error = new Error(JSON.stringify({ code: "quota" }));
    renderDrawer();
    open();
    expect(await screen.findByText("Limite diário de mensagens atingido.")).toBeInTheDocument();
  });

  it("erro desconhecido vira mensagem genérica", async () => {
    chat.error = new Error("boom");
    renderDrawer();
    open();
    expect(await screen.findByText("Não foi possível responder agora.")).toBeInTheDocument();
  });
});
