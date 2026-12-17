import { describe, expect, it } from "vitest";
import { classifyInvoiceRisk, invoiceEffect, riskLabel } from "./risk";

describe("classifyInvoiceRisk / riskLabel", () => {
  it("paga, parcial e atrasada são alerta", () => {
    expect(classifyInvoiceRisk("paid")).toBe("alert");
    expect(classifyInvoiceRisk("partial")).toBe("alert");
    expect(classifyInvoiceRisk("overdue")).toBe("alert");
    expect(riskLabel("paid")).toBe("Fatura paga");
    expect(riskLabel("partial")).toBe("Fatura parcialmente paga");
    expect(riskLabel("overdue")).toBe("Fatura fechada (atrasada)");
  });

  it("atual e futura são normais, sem rótulo", () => {
    expect(classifyInvoiceRisk("current")).toBe("normal");
    expect(classifyInvoiceRisk("future")).toBe("normal");
    expect(riskLabel("current")).toBeNull();
    expect(riskLabel("future")).toBeNull();
  });
});

describe("invoiceEffect", () => {
  it("fatura paga que aumenta vira parcial", () => {
    expect(invoiceEffect({ totalCents: 100, paidCents: 100 }, 5)).toEqual({
      totalCents: 105,
      paidCents: 100,
      becomes: "partial",
      diffCents: 5,
    });
  });

  it("sem pagamento segue em aberto; reduzir até o pago quita", () => {
    expect(invoiceEffect({ totalCents: 100, paidCents: 0 }, 10).becomes).toBe("unpaid");
    expect(invoiceEffect({ totalCents: 100, paidCents: 90 }, -10).becomes).toBe("paid");
  });
});
