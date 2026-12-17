import { describe, expect, it } from "vitest";
import { rescaleSplits } from "./splits";

const s = (...v: number[]) => v.map((amountCents, i) => ({ categoryId: `c${i}`, amountCents }));
const total = (xs: { amountCents: number }[]) => xs.reduce((a, b) => a + b.amountCents, 0);

describe("rescaleSplits", () => {
  it("manda o resto para a maior divisão", () => {
    const r = rescaleSplits(s(994, 2780, 2973), 6748);
    expect(total(r)).toBe(6748);
    expect(r.map((x) => x.amountCents)).toEqual([994, 2780, 2974]);
  });

  it("mantém inalterado quando o valor não muda", () => {
    expect(rescaleSplits(s(2350, 3213), 5563).map((x) => x.amountCents)).toEqual([2350, 3213]);
  });

  it("preserva as categorias", () => {
    expect(rescaleSplits(s(100, 300), 800).map((x) => x.categoryId)).toEqual(["c0", "c1"]);
  });

  it("fecha exato e sem divisão ≤ 0 em 50 casos fixos", () => {
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 50; i++) {
      const parts = 1 + rnd(3);
      const splits = s(...Array.from({ length: parts }, () => 500 + rnd(20000)));
      const next = total(splits) + rnd(2001) - 1000;
      const r = rescaleSplits(splits, next);
      expect(total(r)).toBe(next);
      expect(r.every((x) => x.amountCents > 0)).toBe(true);
    }
  });

  it("lança quando alguma divisão ficaria ≤ 0", () => {
    expect(() => rescaleSplits(s(1, 1000), 2)).toThrow("Não foi possível reescalar as divisões");
  });
});
