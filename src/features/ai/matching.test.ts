import { describe, expect, it } from "vitest";
import { APP_ONLY, PDF_AMOUNTS, PDF_ONLY, buildAppAmounts } from "./fixtures/dez-2026";
import { matchStatement, verifyStatementTotal, type AppTx } from "./matching";
import type { StatementExtraction, StatementLine } from "./schemas";

const line = (amountCents: number, date = "2026-11-05", description = "X"): StatementLine => ({
  date,
  description,
  amountCents,
  installmentNumber: null,
  installmentTotal: null,
  cardLast4: null,
  kind: "purchase",
});

let seq = 0;
const tx = (amountCents: number, date = "2026-11-05", description = "X"): AppTx => ({
  id: `t${seq++}`,
  date,
  description,
  amountCents,
  installmentNumber: null,
  installmentTotal: null,
});

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const asc = (xs: number[]) => [...xs].sort((a, b) => a - b);

describe("verifyStatementTotal", () => {
  const base = (total: number, lines: StatementLine[]): StatementExtraction => ({
    statementTotalCents: total,
    dueDate: "2026-12-09",
    lines,
  });

  it("ok quando a soma é igual ao total", () => {
    const r = verifyStatementTotal(base(300, [line(100), line(200)]));
    expect(r).toEqual({ ok: true, sumCents: 300, totalCents: 300 });
  });

  it("falha quando difere em 1 centavo", () => {
    expect(verifyStatementTotal(base(301, [line(100), line(200)])).ok).toBe(false);
  });

  it("falha sem linhas", () => {
    expect(verifyStatementTotal(base(0, [])).ok).toBe(false);
  });
});

describe("matchStatement", () => {
  it("valor repetido no app sobra em onlyApp", () => {
    const r = matchStatement([line(4441)], [tx(4441), tx(4441)]);
    expect(r.matched).toHaveLength(1);
    expect(r.onlyPdf).toHaveLength(0);
    expect(r.onlyApp).toHaveLength(1);
  });

  it("valores quase iguais não casam", () => {
    const r = matchStatement([line(5563)], [tx(5562)]);
    expect(r.matched).toHaveLength(0);
    expect(r.onlyPdf.map((l) => l.amountCents)).toEqual([5563]);
    expect(r.onlyApp.map((t) => t.amountCents)).toEqual([5562]);
  });

  it("desempata pela data mais próxima", () => {
    const near = tx(1000, "2026-11-10");
    const far = tx(1000, "2026-10-01");
    const r = matchStatement([line(1000, "2026-11-11")], [far, near]);
    expect(r.matched[0]?.tx.id).toBe(near.id);
    expect(r.onlyApp[0]?.id).toBe(far.id);
  });

  it("caso real de dezembro/2026", () => {
    const pdf = PDF_AMOUNTS.map((a) => line(a));
    const app = buildAppAmounts().map((a) => tx(a));
    const r = matchStatement(pdf, app);
    expect(asc(r.onlyPdf.map((l) => l.amountCents))).toEqual(asc(PDF_ONLY));
    expect(asc(r.onlyApp.map((t) => t.amountCents))).toEqual(asc(APP_ONLY));
    expect(sum(app.map((t) => t.amountCents)) - sum(pdf.map((l) => l.amountCents))).toBe(50592);
  });
});
