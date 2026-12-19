import { describe, expect, it } from "vitest";
import { bandOf, scoreCandidate, type ScoreInput } from "./score";

function input(
  entry: Partial<ScoreInput["entry"]> = {},
  candidate: Partial<ScoreInput["candidate"]> = {},
): ScoreInput {
  return {
    entry: {
      effectiveDate: "2026-12-10",
      amountCents: 5000,
      merchantKey: "ifood",
      installmentNumber: null,
      installmentTotal: null,
      direction: "out",
      ...entry,
    },
    candidate: {
      date: "2026-12-10",
      amountCents: 5000,
      description: "Aluguel",
      installmentNumber: null,
      installmentTotal: null,
      isPlanned: false,
      ...candidate,
    },
  };
}

describe("scoreCandidate", () => {
  it("valor e data idênticos, parcela igual e previsto → alta, com explicação", () => {
    const r = scoreCandidate(
      input(
        { installmentNumber: 2, installmentTotal: 12 },
        { installmentNumber: 2, installmentTotal: 12, isPlanned: true },
      ),
    );
    expect(r).toMatchObject({
      band: "high",
      explanation: "mesmo valor, mesma data, parcela 2/12 igual",
    });
    expect(r!.score).toBe(95);
  });

  it("valor idêntico, 5 dias de diferença e descrição sem relação → 55, baixa", () => {
    const r = scoreCandidate(input({}, { date: "2026-12-15" }));
    expect(r).toMatchObject({ score: 55, band: "low" });
  });

  it("diferença de R$ 0,50 com data igual e descrição parecida → média", () => {
    const r = scoreCandidate(input({}, { amountCents: 5050, description: "iFood" }));
    expect(r).toMatchObject({ band: "medium" });
    expect(r!.score).toBe(70);
    expect(r!.explanation).toContain("valor");
  });

  it("parcela 3/12 contra 2/12 é descartada", () => {
    expect(
      scoreCandidate(
        input(
          { installmentNumber: 3, installmentTotal: 12 },
          { installmentNumber: 2, installmentTotal: 12 },
        ),
      ),
    ).toBeNull();
  });

  it("fora de ±7 dias (não parcela) é descartada", () => {
    expect(scoreCandidate(input({}, { date: "2026-12-20" }))).toBeNull();
  });

  it("parcela com effectiveDate no mês seguinte ao da fatura do candidato mantém o candidato", () => {
    const r = scoreCandidate(
      input(
        { effectiveDate: "2027-01-05", installmentNumber: 2, installmentTotal: 6 },
        {
          date: "2027-01-05",
          installmentNumber: 2,
          installmentTotal: 6,
          invoiceMonthDate: "2026-12-01",
        },
      ),
    );
    expect(r).not.toBeNull();
  });

  it("parcela com fatura do candidato 2 meses distante é descartada", () => {
    const r = scoreCandidate(
      input(
        { effectiveDate: "2027-03-05", installmentNumber: 2, installmentTotal: 6 },
        {
          date: "2027-03-05",
          installmentNumber: 2,
          installmentTotal: 6,
          invoiceMonthDate: "2026-12-01",
        },
      ),
    );
    expect(r).toBeNull();
  });

  it("nota abaixo de 40 é descartada", () => {
    expect(scoreCandidate(input({}, { amountCents: 9999, date: "2026-12-16" }))).toBeNull();
  });

  it("ignora o sufixo (N/M) da descrição do Bill na semelhança", () => {
    const a = scoreCandidate(input({ merchantKey: "tenis" }, { description: "Tenis (2/6)" }));
    const b = scoreCandidate(input({ merchantKey: "tenis" }, { description: "Tenis" }));
    expect(a!.score).toBe(b!.score);
  });
});

describe("bandOf", () => {
  it("separa as faixas", () => {
    expect(bandOf(80)).toBe("high");
    expect(bandOf(79)).toBe("medium");
    expect(bandOf(60)).toBe("medium");
    expect(bandOf(59)).toBe("low");
    expect(bandOf(40)).toBe("low");
    expect(bandOf(39)).toBeNull();
  });
});
