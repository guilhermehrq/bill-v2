import type { DerivedInvoiceStatus } from "@/features/cards/invoice-status";
import type { InvoiceRisk } from "./schemas";

export function classifyInvoiceRisk(status: DerivedInvoiceStatus): InvoiceRisk {
  return status === "paid" || status === "partial" || status === "overdue" ? "alert" : "normal";
}

const RISK_LABEL: Partial<Record<DerivedInvoiceStatus, string>> = {
  paid: "Fatura paga",
  partial: "Fatura parcialmente paga",
  overdue: "Fatura fechada (atrasada)",
};

export function riskLabel(status: DerivedInvoiceStatus): string | null {
  return RISK_LABEL[status] ?? null;
}

export function invoiceEffect(
  inv: { totalCents: number; paidCents: number },
  deltaCents: number,
): {
  totalCents: number;
  paidCents: number;
  becomes: "paid" | "partial" | "unpaid";
  diffCents: number;
} {
  const totalCents = inv.totalCents + deltaCents;
  const becomes = inv.paidCents <= 0 ? "unpaid" : inv.paidCents >= totalCents ? "paid" : "partial";
  return { totalCents, paidCents: inv.paidCents, becomes, diffCents: deltaCents };
}
