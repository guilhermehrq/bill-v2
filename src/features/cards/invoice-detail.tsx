"use client";

import { ChevronLeft, ChevronRight, CreditCard } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TransactionListItem } from "@/features/transactions/list-queries";
import { NewTransactionTrigger } from "@/features/transactions/new-transaction-trigger";
import { TransactionsList } from "@/features/transactions/transactions-list";
import { format } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { InvoiceDetail, InvoiceNavItem } from "./invoice-queries";
import { INVOICE_STATUS_LABEL, type DerivedInvoiceStatus } from "./invoice-status";
import { ConferirPdfDialog } from "@/features/ai/components/conferir-pdf-dialog";
import { PayInvoiceDialog } from "./pay-invoice-dialog";

type Props = {
  invoice: InvoiceDetail | null;
  card: {
    id: string;
    name: string;
    color: string | null;
    closingDay: number;
    dueDay: number;
    defaultAccountId: string | null;
  };
  currentMonth: string;
  invoices: InvoiceNavItem[];
  accounts: Array<{ id: string; name: string }>;
  transactions: TransactionListItem[];
  aiEnabled?: boolean;
  aiBillingEnabled?: boolean;
  aiCategoryOptions?: Array<{ id: string; name: string }>;
};

const STATUS_TONE: Record<DerivedInvoiceStatus, "default" | "income" | "expense" | "pending"> = {
  paid: "income",
  partial: "pending",
  current: "default",
  future: "default",
  overdue: "expense",
};

export function InvoiceDetailView({
  invoice,
  card,
  currentMonth,
  invoices,
  accounts,
  transactions,
  aiEnabled = false,
  aiBillingEnabled = false,
  aiCategoryOptions = [],
}: Props) {
  const [payOpen, setPayOpen] = useState(false);

  const currentIndex = invoices.findIndex((i) => i.referenceMonth === currentMonth);
  const prev = currentIndex >= 0 ? invoices[currentIndex + 1] : null;
  const next = currentIndex > 0 ? invoices[currentIndex - 1] : null;

  const monthLabel = formatMonthYear(currentMonth);
  const remaining = invoice ? invoice.totalCents - invoice.paidCents : 0;
  const canPay = invoice != null && remaining > 0;

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <div
          className="flex size-12 shrink-0 items-center justify-center rounded-md"
          style={{ backgroundColor: card.color ?? "#6366f1" }}
        >
          <CreditCard className="size-6 text-white" />
        </div>
        <div className="flex-1">
          <Link href="/cartoes" className="text-muted-foreground hover:text-foreground text-xs">
            ← Cartões
          </Link>
          <h1 className="text-2xl font-semibold">{card.name}</h1>
          <p className="text-muted-foreground text-sm">Fatura de {monthLabel}</p>
        </div>
        {invoice && (
          <ConferirPdfDialog
            cardId={card.id}
            invoiceId={invoice.id}
            aiEnabled={aiEnabled}
            billingEnabled={aiBillingEnabled}
            categoryOptions={aiCategoryOptions}
          />
        )}
        {canPay && <Button onClick={() => setPayOpen(true)}>Pagar fatura</Button>}
      </div>

      <div className="flex items-center gap-1">
        {prev ? (
          <Link
            href={`/cartoes/${card.id}?mes=${prev.referenceMonth}`}
            aria-label="Fatura anterior"
            className="hover:bg-accent inline-flex size-9 items-center justify-center rounded-md"
          >
            <ChevronLeft className="size-4" />
          </Link>
        ) : (
          <Button variant="ghost" size="icon" disabled>
            <ChevronLeft className="size-4" />
          </Button>
        )}
        <span className="tabular px-3 text-sm font-medium">{monthLabel}</span>
        {next ? (
          <Link
            href={`/cartoes/${card.id}?mes=${next.referenceMonth}`}
            aria-label="Próxima fatura"
            className="hover:bg-accent inline-flex size-9 items-center justify-center rounded-md"
          >
            <ChevronRight className="size-4" />
          </Link>
        ) : (
          <Button variant="ghost" size="icon" disabled>
            <ChevronRight className="size-4" />
          </Button>
        )}
      </div>

      {!invoice ? (
        <Card className="p-8 text-center">
          <p className="text-muted-foreground text-sm">
            Nenhuma fatura para {monthLabel}. Lance uma compra no cartão para gerar uma fatura
            automaticamente.
          </p>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Card className="p-4">
              <p className="text-muted-foreground text-xs uppercase">Total</p>
              <p className="tabular text-2xl font-semibold">{format(invoice.totalCents)}</p>
              <p className="text-muted-foreground text-xs">
                {invoice.transactions.length}{" "}
                {invoice.transactions.length === 1 ? "transação" : "transações"}
              </p>
            </Card>
            <Card className="p-4">
              <p className="text-muted-foreground text-xs uppercase">Fechamento</p>
              <p className="tabular text-lg font-semibold">{formatDate(invoice.closingDate)}</p>
              <p className="text-muted-foreground text-xs">vence {formatDate(invoice.dueDate)}</p>
            </Card>
            <Card className="p-4">
              <p className="text-muted-foreground text-xs uppercase">Status</p>
              {(() => {
                const tone = STATUS_TONE[invoice.status];
                return (
                  <p
                    className={cn(
                      "text-base font-semibold",
                      tone === "income" && "text-income",
                      tone === "expense" && "text-expense",
                      tone === "pending" && "text-pending",
                    )}
                  >
                    {INVOICE_STATUS_LABEL[invoice.status]}
                  </p>
                );
              })()}
              {invoice.paidCents > 0 && (
                <p className="text-muted-foreground text-xs">
                  {format(invoice.paidCents)} pagos · {format(remaining)} devido
                </p>
              )}
            </Card>
          </div>

          {invoice.byCategory.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Por categoria</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {invoice.byCategory.slice(0, 6).map((cat) => (
                  <div key={cat.categoryName} className="flex items-center gap-3">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: cat.color ?? "#6366f1" }}
                      aria-hidden
                    />
                    <span className="flex-1 truncate text-sm">{cat.categoryName}</span>
                    <span className="tabular text-sm font-medium">{format(cat.totalCents)}</span>
                    <span className="text-muted-foreground tabular w-10 text-right text-xs">
                      {cat.percentage}%
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <section className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-medium">Transações ({transactions.length})</h2>
              <NewTransactionTrigger size="sm" variant="outline" cardId={card.id} label="Nova" />
            </div>
            {transactions.length === 0 ? (
              <Card className="p-6 text-center">
                <p className="text-muted-foreground text-sm">Nenhuma transação nesta fatura.</p>
              </Card>
            ) : (
              <TransactionsList items={transactions} />
            )}
          </section>

          <PayInvoiceDialog
            open={payOpen}
            onOpenChange={setPayOpen}
            invoiceId={invoice.id}
            totalCents={invoice.totalCents}
            paidCents={invoice.paidCents}
            dueDate={invoice.dueDate}
            defaultAccountId={card.defaultAccountId}
            accounts={accounts}
          />
        </>
      )}
    </div>
  );
}

function formatMonthYear(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number, number];
  const names = [
    "Janeiro",
    "Fevereiro",
    "Março",
    "Abril",
    "Maio",
    "Junho",
    "Julho",
    "Agosto",
    "Setembro",
    "Outubro",
    "Novembro",
    "Dezembro",
  ];
  return `${names[m - 1]} ${y}`;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y!.slice(-2)}`;
}
