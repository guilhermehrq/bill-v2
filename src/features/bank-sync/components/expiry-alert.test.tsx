import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExpiryAlert } from "./expiry-alert";

describe("ExpiryAlert", () => {
  afterEach(() => cleanup());

  it("31 dias: não renderiza nada", () => {
    const { container } = render(<ExpiryAlert daysToExpire={31} expired={false} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("30 dias: avisa que expira em 30 dias", () => {
    render(<ExpiryAlert daysToExpire={30} expired={false} />);
    expect(screen.getByText(/expira em 30 dias/)).toBeInTheDocument();
  });
  it("1 dia usa o singular", () => {
    render(<ExpiryAlert daysToExpire={1} expired={false} />);
    expect(screen.getByText(/expira em 1 dia\b/)).toBeInTheDocument();
  });
  it("expirada: mostra o alerta de expirado", () => {
    render(<ExpiryAlert daysToExpire={-2} expired />);
    expect(screen.getByText(/expirou/i)).toBeInTheDocument();
  });
  it("null sem expiração: vazio", () => {
    const { container } = render(<ExpiryAlert daysToExpire={null} expired={false} />);
    expect(container).toBeEmptyDOMElement();
  });
});
