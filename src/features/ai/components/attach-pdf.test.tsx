import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/cards/invoice-actions", () => ({
  listInvoicesAction: vi.fn(async () => ({ ok: true, data: [] })),
}));

import { AttachPdf } from "./attach-pdf";

const renderIt = () =>
  render(<AttachPdf cards={[{ id: "c1", name: "Itaú Black", color: null }]} onSummary={vi.fn()} />);

const pick = (file: File) =>
  fireEvent.change(screen.getByLabelText("Arquivo PDF da fatura"), { target: { files: [file] } });

describe("AttachPdf", () => {
  afterEach(() => cleanup());

  it("recusa arquivo que não é PDF", () => {
    renderIt();
    pick(new File(["x"], "a.png", { type: "image/png" }));
    expect(screen.getByText("Envie um arquivo PDF.")).toBeInTheDocument();
  });

  it("avisa quando o PDF passa de 4 MB", () => {
    renderIt();
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "a.pdf", {
      type: "application/pdf",
    });
    pick(big);
    expect(screen.getByText("O PDF passa de 4 MB.")).toBeInTheDocument();
  });
});
