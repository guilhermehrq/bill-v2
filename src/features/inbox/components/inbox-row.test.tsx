import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BankEntryRow } from "@/db/schema";
import type { Suggestion } from "../analyze";
import { toInboxRow, type InboxRow as InboxRowData } from "../inbox-query";
import { InboxRow, type RowExtras } from "./inbox-row";

vi.mock("../actions", () => ({
  linkAction: vi.fn(),
  previewLinkAction: vi.fn(),
  createAction: vi.fn(),
  transferAction: vi.fn(),
  payInvoiceEntryAction: vi.fn(),
  ignoreAction: vi.fn(),
}));
vi.mock("../rules-actions", () => ({ saveRuleAction: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const cands = [
  { transactionId: "t1", score: 92, band: "high" as const, explanation: "mesmo valor, 1 dia" },
  { transactionId: "t2", score: 70, band: "medium" as const, explanation: "valor próximo" },
];

const suggestion = (over: Partial<Suggestion> = {}): Suggestion => ({
  action: "link",
  confidence: "high",
  candidates: cands,
  name: null,
  categoryId: null,
  origin: "lançamento parecido no Bill",
  ...over,
});

const row = (s: Suggestion | null, over: Partial<InboxRowData> = {}): InboxRowData => ({
  id: "e1",
  status: "pending",
  date: "2026-12-10",
  effectiveDate: "2026-12-10",
  amountCents: 5000,
  direction: "out",
  descriptionRaw: "MERCADO X",
  merchantKey: "mercado x",
  installmentNumber: null,
  installmentTotal: null,
  bankStatus: "POSTED",
  accountId: "acc-1",
  creditCardId: null,
  suggestion: s,
  pairEntryId: null,
  resolvedTransactionId: null,
  previousStatus: null,
  changeBefore: null,
  changeAfter: null,
  ...over,
});

const extras = (over: Partial<RowExtras> = {}): RowExtras => ({
  destinationName: "Nubank",
  destinationKind: "account",
  candidates: {
    t1: { description: "Mercado do bairro", date: "2026-12-09", amountCents: 5000 },
    t2: { description: "Mercado central", date: "2026-12-08", amountCents: 5100 },
  },
  invoices: [],
  defaultInvoiceId: null,
  risk: null,
  ...over,
});

const accounts = [
  { id: "acc-1", name: "Nubank" },
  { id: "acc-2", name: "Itaú" },
];

afterEach(() => cleanup());

describe("InboxRow", () => {
  it("sugestão link alta: mostra o vínculo, a explicação e os quatro botões", () => {
    render(<InboxRow row={row(suggestion())} extras={extras()} accounts={accounts} />);
    expect(screen.getByText(/Vincular a/)).toBeInTheDocument();
    expect(screen.getByText(/Mercado do bairro/)).toBeInTheDocument();
    expect(screen.getByText(/mesmo valor, 1 dia/)).toBeInTheDocument();
    expect(screen.getByLabelText("Confiança alta")).toHaveTextContent("●●●");
    for (const name of ["Vincular", "Outro", "Criar", "Ignorar"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("confiança média e baixa mostram os pontos certos", () => {
    const { rerender } = render(
      <InboxRow
        row={row(suggestion({ confidence: "medium" }))}
        extras={extras()}
        accounts={accounts}
      />,
    );
    expect(screen.getByLabelText("Confiança média")).toHaveTextContent("●●○");
    rerender(
      <InboxRow
        row={row(suggestion({ confidence: "low" }))}
        extras={extras()}
        accounts={accounts}
      />,
    );
    expect(screen.getByLabelText("Confiança baixa")).toHaveTextContent("●○○");
  });

  it("invoiceShort: não oferece pagar e mostra quanto falta", () => {
    const s = suggestion({
      action: "invoiceShort",
      candidates: [],
      invoiceId: "inv-1",
      missingCents: 12345,
    });
    render(<InboxRow row={row(s)} extras={extras()} accounts={accounts} />);
    expect(screen.getByText(/faltam R\$\s?123,45/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pagamento|pagar/i })).toBeNull();
  });

  it("payInvoice oferece o botão de registrar o pagamento", () => {
    const s = suggestion({ action: "payInvoice", candidates: [], invoiceId: "inv-1" });
    render(<InboxRow row={row(s)} extras={extras()} accounts={accounts} />);
    expect(screen.getByRole("button", { name: /registrar pagamento/i })).toBeInTheDocument();
  });

  it("fatura de risco: mostra o selo e não oferece o botão rápido de criar", () => {
    const s = suggestion({
      action: "create",
      candidates: [],
      name: "Café",
      categoryId: "cat-1",
    });
    render(
      <InboxRow
        row={row(s, { accountId: null, creditCardId: "card-1" })}
        extras={extras({
          destinationKind: "card",
          destinationName: "Visa",
          risk: "Fatura paga (12/2026)",
        })}
        accounts={accounts}
      />,
    );
    expect(screen.getByText(/risco de fatura/i)).toBeInTheDocument();
    expect(screen.getByText(/Fatura paga \(12\/2026\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Criar" })).toBeNull();
    expect(screen.getByRole("button", { name: /revisar e criar/i })).toBeInTheDocument();
  });

  it("create sem risco tem o botão rápido e a fatura de destino editável no cartão", () => {
    const s = suggestion({ action: "create", candidates: [], name: "Café", categoryId: "cat-1" });
    render(
      <InboxRow
        row={row(s, { accountId: null, creditCardId: "card-1" })}
        extras={extras({
          destinationKind: "card",
          destinationName: "Visa",
          invoices: [
            { id: "inv-1", label: "dez/2026" },
            { id: "inv-2", label: "jan/2027" },
          ],
          defaultInvoiceId: "inv-1",
        })}
        accounts={accounts}
      />,
    );
    expect(screen.getByRole("button", { name: "Criar" })).toBeInTheDocument();
    const select = screen.getByLabelText("Fatura de destino") as HTMLSelectElement;
    expect(select.value).toBe("inv-1");
  });

  it("sem sugestão (ou análise falhou): só permite criar e ignorar", () => {
    render(<InboxRow row={row(null)} extras={extras()} accounts={accounts} />);
    expect(screen.getByRole("button", { name: "Criar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ignorar" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Vincular" })).toBeNull();
  });

  it("o `row` que a tela recebe nunca inclui `raw`", () => {
    const entry = {
      id: "e1",
      status: "pending",
      date: "2026-12-10",
      effectiveDate: "2026-12-10",
      amountCents: 5000,
      direction: "out",
      descriptionRaw: "X",
      merchantKey: "x",
      installmentNumber: null,
      installmentTotal: null,
      bankStatus: "POSTED",
      accountId: "a",
      creditCardId: null,
      suggestion: null,
      pairEntryId: null,
      resolvedTransactionId: null,
      previousStatus: null,
      changeBefore: null,
      changeAfter: null,
      raw: { segredo: "token-pluggy" },
      lastPayloadHash: "h",
      fingerprint: "fp",
      externalId: "ext",
    } as unknown as BankEntryRow;
    const json = JSON.stringify(toInboxRow(entry));
    expect(json).not.toContain("raw");
    expect(json).not.toContain("token-pluggy");
    expect(json).not.toContain("lastPayloadHash");
    expect(json).not.toContain("externalId");
  });
});
