import { describe, expect, it } from "vitest";
import { operationSchema, statementExtractionSchema } from "./schemas";

const uuid = "0f0e0d0c-0b0a-4908-8706-050403020100";

const baseLine = {
  date: "2026-11-05",
  description: "SAVEGNAGO LOJA 11 FRAN",
  amountCents: 3469,
  installmentNumber: null,
  installmentTotal: null,
  cardLast4: "9643",
  kind: "purchase" as const,
};

describe("operationSchema", () => {
  it("aceita apagar válido", () => {
    const r = operationSchema.safeParse({
      id: "op1",
      type: "delete",
      transactionId: uuid,
      reason: "Duplicata",
      evidence: "O PDF tem uma linha só",
    });
    expect(r.success).toBe(true);
  });

  it("rejeita tipo de operação fora do conjunto fechado", () => {
    const r = operationSchema.safeParse({
      id: "op1",
      type: "sql",
      transactionId: uuid,
      reason: "x",
      evidence: "y",
    });
    expect(r.success).toBe(false);
  });

  it("rejeita alterar com valor menor ou igual a zero", () => {
    const r = operationSchema.safeParse({
      id: "op2",
      type: "update",
      transactionId: uuid,
      changes: { amountCents: 0 },
      reason: "x",
      evidence: "y",
    });
    expect(r.success).toBe(false);
  });

  it("aceita criar com categoria nula (o usuário escolhe)", () => {
    const r = operationSchema.safeParse({
      id: "op3",
      type: "create",
      fields: {
        description: "Uber (SP)",
        amountCents: 3994,
        kind: "expense",
        date: "2026-11-05",
        invoiceId: uuid,
        categoryId: null,
      },
      reason: "Falta no app",
      evidence: "Linha do PDF",
    });
    expect(r.success).toBe(true);
  });
});

describe("statementExtractionSchema", () => {
  it("aceita uma extração válida", () => {
    const r = statementExtractionSchema.safeParse({
      statementTotalCents: 3469,
      dueDate: "2026-12-09",
      lines: [baseLine],
    });
    expect(r.success).toBe(true);
  });

  it("rejeita valor não inteiro", () => {
    const r = statementExtractionSchema.safeParse({
      statementTotalCents: 10,
      dueDate: "2026-12-09",
      lines: [{ ...baseLine, amountCents: 34.69 }],
    });
    expect(r.success).toBe(false);
  });

  it("rejeita data fora do formato AAAA-MM-DD", () => {
    const r = statementExtractionSchema.safeParse({
      statementTotalCents: 3469,
      dueDate: "09/12/2026",
      lines: [baseLine],
    });
    expect(r.success).toBe(false);
  });
});
