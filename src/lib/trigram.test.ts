import { describe, expect, it } from "vitest";
import { trigramSimilarity } from "./trigram";

describe("trigramSimilarity", () => {
  it("textos iguais valem 1", () => {
    expect(trigramSimilarity("ifood", "ifood")).toBe(1);
  });
  it("textos sem relação ficam abaixo de 0,2", () => {
    expect(trigramSimilarity("ifood", "uber")).toBeLessThan(0.2);
  });
  it("variações do mesmo nome passam de 0,5", () => {
    expect(trigramSimilarity("uber eats", "ubereats")).toBeGreaterThan(0.5);
  });
  it("é simétrica", () => {
    expect(trigramSimilarity("padaria sao jose", "padaria jose")).toBe(
      trigramSimilarity("padaria jose", "padaria sao jose"),
    );
  });
  it("vazio vale 0", () => {
    expect(trigramSimilarity("", "ifood")).toBe(0);
    expect(trigramSimilarity("", "")).toBe(0);
  });
});
