"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { runSyncNowAction } from "@/features/bank-sync/actions";
import { format } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { InboxFilters, InboxRow as InboxRowData, InboxTab } from "../inbox-query";
import { BatchDialog } from "./batch-dialog";
import { ChangedView } from "./changed-view";
import { InboxRow, type RowExtras } from "./inbox-row";
import { MissingView } from "./missing-view";

type Option = { id: string; name: string };

const TABS: { key: InboxTab; label: string }[] = [
  { key: "pending", label: "Pendentes" },
  { key: "changed", label: "Alterados pelo banco" },
  { key: "missing", label: "Sumiram do banco" },
  { key: "ignored", label: "Ignorados" },
  { key: "resolved", label: "Resolvidos" },
];

const selectClass =
  "border-input bg-background h-8 rounded-lg border px-2 text-sm outline-none focus-visible:ring-2";

function href(tab: InboxTab, f: Omit<InboxFilters, "tab">) {
  const p = new URLSearchParams({ tab });
  if (f.destination) p.set("destino", f.destination);
  if (f.confidence) p.set("confianca", f.confidence);
  if (f.action) p.set("tipo", f.action);
  return `/importar?${p.toString()}`;
}

export function InboxView({
  tab,
  filters,
  rows,
  extras,
  counts,
  accounts,
  cards,
}: {
  tab: InboxTab;
  filters: Omit<InboxFilters, "tab">;
  rows: InboxRowData[];
  extras: Record<string, RowExtras>;
  counts: Record<InboxTab, number>;
  accounts: Option[];
  cards: Option[];
}) {
  const router = useRouter();
  const [syncing, startSync] = useTransition();

  function setFilter(key: "destination" | "confidence" | "action", value: string) {
    router.replace(href(tab, { ...filters, [key]: value || undefined }));
  }

  function sync() {
    startSync(async () => {
      const r = await runSyncNowAction();
      if (r.ok) toast.success("Busca concluída");
      else toast.error(r.error);
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Caixa de entrada</h1>
        <div className="flex gap-2">
          {tab === "pending" && <BatchDialog />}
          <Button variant="outline" disabled={syncing} onClick={sync}>
            {syncing ? "Buscando…" : "Buscar agora"}
          </Button>
        </div>
      </div>

      <nav className="flex gap-1 overflow-x-auto border-b" aria-label="Abas da caixa de entrada">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={href(t.key, filters)}
            className={cn(
              "border-b-2 px-3 py-2 text-sm whitespace-nowrap",
              t.key === tab
                ? "border-brand text-foreground"
                : "text-muted-foreground hover:text-foreground border-transparent",
            )}
          >
            {t.label}
            {counts[t.key] > 0 && (
              <span className="bg-secondary ml-1.5 rounded-full px-1.5 py-0.5 text-[10px]">
                {counts[t.key]}
              </span>
            )}
          </Link>
        ))}
      </nav>

      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Conta ou cartão"
          className={selectClass}
          value={filters.destination ?? ""}
          onChange={(e) => setFilter("destination", e.target.value)}
        >
          <option value="">Todas as contas e cartões</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
          {cards.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {tab === "pending" && (
          <>
            <select
              aria-label="Confiança"
              className={selectClass}
              value={filters.confidence ?? ""}
              onChange={(e) => setFilter("confidence", e.target.value)}
            >
              <option value="">Qualquer confiança</option>
              <option value="high">Alta</option>
              <option value="medium">Média</option>
              <option value="low">Baixa</option>
            </select>
            <select
              aria-label="Tipo"
              className={selectClass}
              value={filters.action ?? ""}
              onChange={(e) => setFilter("action", e.target.value)}
            >
              <option value="">Qualquer tipo</option>
              <option value="link">Vincular</option>
              <option value="create">Criar</option>
              <option value="createInstallments">Compra parcelada</option>
              <option value="transfer">Transferência</option>
              <option value="payInvoice">Pagar fatura</option>
              <option value="createRefund">Estorno</option>
            </select>
          </>
        )}
      </div>

      {tab === "changed" ? (
        <ChangedView rows={rows} />
      ) : tab === "missing" ? (
        <MissingView rows={rows} />
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nada por aqui.</p>
      ) : tab === "pending" ? (
        <div className="space-y-3">
          {rows.map((r) => {
            const x = extras[r.id];
            return x ? <InboxRow key={r.id} row={r} extras={x} accounts={accounts} /> : null;
          })}
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((r) => (
            <Card key={r.id} className="flex items-center justify-between gap-2 p-3 text-sm">
              <span className="min-w-0 truncate">
                {r.descriptionRaw}
                <span className="text-muted-foreground ml-2 text-xs">
                  {extras[r.id]?.destinationName} · {r.date.split("-").reverse().join("/")}
                </span>
              </span>
              <span>{format(r.amountCents)}</span>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
