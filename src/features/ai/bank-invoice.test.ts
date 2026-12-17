import { describe, expect, it } from "vitest";
import { bankReferenceMonth } from "./bank-invoice";

describe("bankReferenceMonth", () => {
  it("o dia do fechamento pertence à fatura seguinte", () => {
    expect(bankReferenceMonth("2026-11-01", 2)).toBe("2026-11-01");
    expect(bankReferenceMonth("2026-11-02", 2)).toBe("2026-12-01");
    expect(bankReferenceMonth("2026-11-03", 2)).toBe("2026-12-01");
  });

  it("vira o ano em dezembro", () => {
    expect(bankReferenceMonth("2026-12-31", 2)).toBe("2027-01-01");
  });
});
