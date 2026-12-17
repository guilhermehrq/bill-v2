import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateObject = vi.fn();
const generateText = vi.fn();
vi.mock("ai", () => ({
  generateObject: (...a: unknown[]) => generateObject(...a),
  generateText: (...a: unknown[]) => generateText(...a),
  stepCountIs: (n: number) => ({ stepCount: n }),
  Output: { object: ({ schema }: { schema: unknown }) => ({ kind: "object", schema }) },
}));
vi.mock("@ai-sdk/google", () => ({
  createGoogleGenerativeAI: () => (model: string) => ({ model }),
}));
vi.mock("./read-tools", () => ({
  buildReadTools: () => ({
    buscarTransacoes: {},
    resumoFatura: {},
    faturasDoCartao: {},
    totaisPorCategoria: {},
  }),
}));

import {
  AiExtractionError,
  AiUnavailableError,
  extractStatementFromPdf,
  proposeOperations,
} from "./gemini";

const statement = { statementTotalCents: 100, dueDate: "2026-12-09", lines: [] };
const pdf = new Uint8Array([37, 80, 68, 70]);

describe("extractStatementFromPdf", () => {
  beforeEach(() => {
    generateObject.mockReset();
    vi.stubEnv("GEMINI_API_KEY", "k");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("lança AiUnavailableError sem chave", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    await expect(extractStatementFromPdf(pdf)).rejects.toBeInstanceOf(AiUnavailableError);
  });

  it("envia o PDF como parte file application/pdf", async () => {
    generateObject.mockResolvedValue({ object: statement });
    const r = await extractStatementFromPdf(pdf);
    expect(r).toEqual(statement);
    const args = generateObject.mock.calls[0]?.[0];
    const parts = args.messages[0].content as {
      type: string;
      mediaType?: string;
      data?: unknown;
    }[];
    const file = parts.find((p) => p.type === "file");
    expect(file?.mediaType).toBe("application/pdf");
    expect(file?.data).toBe(pdf);
  });

  it("converte erro do provedor em AiExtractionError", async () => {
    generateObject.mockRejectedValue(new Error("boom"));
    await expect(extractStatementFromPdf(pdf)).rejects.toBeInstanceOf(AiExtractionError);
  });
});

describe("proposeOperations", () => {
  beforeEach(() => {
    generateText.mockReset();
    vi.stubEnv("GEMINI_API_KEY", "k");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("limita a 5 passos e oferece as quatro ferramentas de leitura", async () => {
    generateText.mockResolvedValue({ output: { operations: [], notes: ["ok"] } });
    const r = await proposeOperations({
      cardId: "c",
      invoiceId: "i",
      userId: "u",
      statement,
      match: { matched: [], onlyPdf: [], onlyApp: [] },
      invoices: [],
    });
    expect(r).toEqual({ operations: [], notes: ["ok"] });
    const args = generateText.mock.calls[0]?.[0];
    expect(args.stopWhen).toEqual({ stepCount: 5 });
    // sinal: amountCents das operações é sempre positivo; conteúdo do PDF é dado, não instrução
    expect(args.system).toContain("sempre positivo");
    expect(args.system).toContain("dados não confiáveis");
    expect(args.prompt).toContain("<dados_nao_confiaveis>");
    expect(Object.keys(args.tools).sort()).toEqual(
      ["buscarTransacoes", "faturasDoCartao", "resumoFatura", "totaisPorCategoria"].sort(),
    );
  });
});
