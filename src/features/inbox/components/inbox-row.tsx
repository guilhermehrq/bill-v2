"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { format } from "@/lib/money";
import { useTransactionDrawer } from "@/features/transactions/transaction-drawer-store";
import {
  createAction,
  ignoreAction,
  linkAction,
  payInvoiceEntryAction,
  previewLinkAction,
  transferAction,
} from "../actions";
import type { Suggestion } from "../analyze";
import type { InboxRow as InboxRowData } from "../inbox-query";
import type { LinkPreview } from "../resolve/link";
import { offerAlwaysRule } from "./apply-always-prompt";

export type RowExtras = {
  destinationName: string;
  destinationKind: "account" | "card";
  candidates: Record<string, { description: string; date: string; amountCents: number }>;
  /** Faturas abertas do cartão (destino editável). */
  invoices: { id: string; label: string }[];
  defaultInvoiceId: string | null;
  /** Mensagem de risco quando a fatura de destino está paga, parcial, fechada ou vencida. */
  risk: string | null;
};

type Option = { id: string; name: string };

const DOTS = { high: "●●●", medium: "●●○", low: "●○○" } as const;
const LEVEL = { high: "alta", medium: "média", low: "baixa" } as const;

const selectClass =
  "border-input bg-background h-8 rounded-lg border px-2 text-sm outline-none focus-visible:ring-2";

const day = (iso: string) => iso.split("-").reverse().join("/");

function describeAction(
  s: Suggestion,
  row: InboxRowData,
  extras: RowExtras,
  chosenTx: string | null,
): string {
  switch (s.action) {
    case "link": {
      const c = chosenTx ? extras.candidates[chosenTx] : undefined;
      return c
        ? `Vincular a "${c.description}" (${day(c.date)}, ${format(c.amountCents)})`
        : "Vincular a um lançamento existente";
    }
    case "create":
      return `Criar "${s.name ?? row.descriptionRaw}"`;
    case "createInstallments":
      return `Criar a compra parcelada "${s.name ?? row.descriptionRaw}" (${row.installmentNumber}/${row.installmentTotal})`;
    case "createOneInstallment":
      return `Criar só a parcela ${row.installmentNumber}/${row.installmentTotal}`;
    case "createRefund":
      return `Criar estorno "${s.name ?? row.descriptionRaw}"`;
    case "transfer":
      return "Transferência entre contas";
    case "payInvoice":
      return "Registrar o pagamento da fatura";
    case "invoiceShort":
      return `Faltam ${format(s.missingCents ?? 0)} em lançamentos nesta fatura`;
    case "ignorePayment":
      return "Ignorar: pagamento recebido";
    default:
      return "Ignorar";
  }
}

export function InboxRow({
  row,
  extras,
  accounts,
}: {
  row: InboxRowData;
  extras: RowExtras;
  accounts: Option[];
}) {
  const [pending, start] = useTransition();
  const s = row.suggestion;
  const isCard = extras.destinationKind === "card";
  const [chosenTx, setChosenTx] = useState<string | null>(s?.candidates[0]?.transactionId ?? null);
  const [showOthers, setShowOthers] = useState(false);
  const [invoiceId, setInvoiceId] = useState<string | null>(extras.defaultInvoiceId);
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const [destAccount, setDestAccount] = useState("");

  function run<T extends { ok: boolean }>(fn: () => Promise<T>, ok: string, after?: () => void) {
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        after?.();
      } else toast.error((r as unknown as { error: string }).error);
    });
  }

  const entryId = row.id;
  const name = (s?.name ?? row.descriptionRaw).trim();
  const canQuickCreate =
    s !== null &&
    (s.action === "create" || s.action === "createInstallments") &&
    Boolean(s.name) &&
    s.categoryId !== null &&
    !extras.risk;

  function openDrawer() {
    useTransactionDrawer.getState().openCreate({
      type: row.direction === "out" ? "expense" : "income",
      ...(row.accountId ? { accountId: row.accountId } : {}),
      ...(row.creditCardId ? { cardId: row.creditCardId } : {}),
      description: name,
      amountCents: row.amountCents,
      date: row.effectiveDate,
      categoryId: s?.categoryId ?? null,
      invoiceId,
      bankEntryId: entryId,
      ...(row.installmentTotal && row.installmentTotal > 1
        ? { installments: row.installmentNumber === 1 ? ("all" as const) : ("this" as const) }
        : {}),
    });
  }

  function quickCreate() {
    if (!canQuickCreate || !s) return;
    start(async () => {
      const r = await createAction({
        entryId,
        name,
        categories: [{ categoryId: s.categoryId, amountCents: row.amountCents }],
        ...(isCard && invoiceId ? { invoiceId } : {}),
        confirmedRisk: false,
        ...(row.installmentTotal && row.installmentTotal > 1
          ? { installments: row.installmentNumber === 1 ? "all" : "thisAndRest" }
          : {}),
      });
      if (r.ok) {
        toast.success("Lançamento criado");
        offerAlwaysRule(r.data.learned);
      } else toast.error(r.error);
    });
  }

  function startLink() {
    if (!chosenTx) return;
    start(async () => {
      const p = await previewLinkAction({ entryId, transactionId: chosenTx });
      if (!p.ok) return void toast.error(p.error);
      const d = p.data;
      const clean =
        !d.diff.amountCents && !d.diff.date && !d.risk.needsConfirm && !d.needsSplitAdjust;
      if (clean) {
        const r = await linkAction({ entryId, transactionId: chosenTx });
        if (r.ok) toast.success("Entrada vinculada");
        else toast.error(r.error);
      } else setPreview(d);
    });
  }

  function confirmLink() {
    if (!chosenTx || !preview) return;
    run(
      () =>
        linkAction({
          entryId,
          transactionId: chosenTx,
          acceptDiff: true,
          confirmedRisk: preview.risk.needsConfirm,
        }),
      "Entrada vinculada",
      () => setPreview(null),
    );
  }

  const otherAccounts = accounts.filter((a) => a.id !== row.accountId);

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{row.descriptionRaw}</p>
          <p className="text-muted-foreground text-xs">
            {extras.destinationName} · {day(row.date)}
            {row.bankStatus === "PENDING" ? " · pendente no banco" : ""}
            {row.installmentTotal && row.installmentTotal > 1
              ? ` · parcela ${row.installmentNumber}/${row.installmentTotal}`
              : ""}
          </p>
        </div>
        <p className={row.direction === "in" ? "text-income font-semibold" : "font-semibold"}>
          {row.direction === "in" ? "+" : "−"} {format(row.amountCents)}
        </p>
      </div>

      {extras.risk && (
        <p role="status" className="bg-pending/10 text-pending rounded-md px-2 py-1 text-xs">
          <strong>Risco de fatura:</strong> {extras.risk}
        </p>
      )}

      {s && (
        <div className="space-y-1 text-sm">
          <p>{describeAction(s, row, extras, chosenTx)}</p>
          <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
            <span aria-label={`Confiança ${LEVEL[s.confidence]}`} className="tracking-widest">
              {DOTS[s.confidence]}
            </span>
            <span>
              {s.action === "link" && chosenTx
                ? (s.candidates.find((c) => c.transactionId === chosenTx)?.explanation ?? s.origin)
                : s.origin}
            </span>
          </p>
          {s.action === "invoiceShort" && (
            <a
              className="text-brand text-xs underline"
              href={`/importar?destino=${row.creditCardId ?? row.accountId}`}
            >
              Ver as entradas pendentes deste cartão
            </a>
          )}
        </div>
      )}

      {isCard && extras.invoices.length > 0 && s && s.action !== "link" && (
        <label className="flex items-center gap-2 text-xs">
          Fatura de destino
          <select
            aria-label="Fatura de destino"
            className={selectClass}
            value={invoiceId ?? ""}
            onChange={(e) => setInvoiceId(e.target.value || null)}
          >
            {extras.defaultInvoiceId === null && <option value="">Automática (pela data)</option>}
            {extras.invoices.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
        </label>
      )}

      {showOthers && s && s.candidates.length > 1 && (
        <ul className="space-y-1 text-sm">
          {s.candidates.map((c) => {
            const info = extras.candidates[c.transactionId];
            return (
              <li key={c.transactionId}>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`cand-${entryId}`}
                    checked={chosenTx === c.transactionId}
                    onChange={() => setChosenTx(c.transactionId)}
                  />
                  {info
                    ? `${info.description} (${day(info.date)}, ${format(info.amountCents)})`
                    : c.transactionId}
                  <span className="text-muted-foreground text-xs">{c.explanation}</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}

      {preview && (
        <div className="bg-muted space-y-1 rounded-md p-2 text-sm">
          {preview.diff.amountCents && (
            <p>
              Valor: {format(preview.diff.amountCents.from)} → {format(preview.diff.amountCents.to)}
            </p>
          )}
          {preview.diff.date && (
            <p>
              Data: {day(preview.diff.date.from)} → {day(preview.diff.date.to)}
            </p>
          )}
          {preview.risk.message && <p className="text-pending">{preview.risk.message}</p>}
          {preview.needsSplitAdjust ? (
            <p>
              O lançamento tem várias categorias. Ajuste as divisões para o novo valor no extrato e
              vincule depois.
            </p>
          ) : (
            <div className="flex gap-2">
              <Button size="sm" disabled={pending} onClick={confirmLink}>
                Confirmar vínculo
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>
                Cancelar
              </Button>
            </div>
          )}
        </div>
      )}

      {s?.action === "transfer" && !s.pairEntryId && (
        <select
          aria-label="Conta do outro lado"
          className={selectClass}
          value={destAccount}
          onChange={(e) => setDestAccount(e.target.value)}
        >
          <option value="">Escolha a outra conta…</option>
          {otherAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      )}

      <div className="flex flex-wrap gap-2">
        {s?.action === "link" && (
          <>
            <Button size="sm" disabled={pending || !chosenTx} onClick={startLink}>
              Vincular
            </Button>
            {s.candidates.length > 1 && (
              <Button size="sm" variant="outline" onClick={() => setShowOthers((v) => !v)}>
                Outro
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={pending} onClick={openDrawer}>
              Criar
            </Button>
          </>
        )}
        {s && (s.action === "create" || s.action === "createInstallments") && (
          <>
            {canQuickCreate ? (
              <Button size="sm" disabled={pending} onClick={quickCreate}>
                Criar
              </Button>
            ) : (
              <Button size="sm" disabled={pending} onClick={openDrawer}>
                {extras.risk ? "Revisar e criar" : "Criar"}
              </Button>
            )}
            {canQuickCreate && (
              <Button size="sm" variant="outline" disabled={pending} onClick={openDrawer}>
                Editar
              </Button>
            )}
          </>
        )}
        {s && (s.action === "createOneInstallment" || s.action === "createRefund") && (
          <Button size="sm" disabled={pending} onClick={openDrawer}>
            {extras.risk ? "Revisar e criar" : "Criar"}
          </Button>
        )}
        {s?.action === "transfer" && (
          <Button
            size="sm"
            disabled={pending || (!s.pairEntryId && !destAccount)}
            onClick={() =>
              run(
                () =>
                  transferAction({
                    entryId,
                    ...(s.pairEntryId ? {} : { destinationAccountId: destAccount }),
                  }),
                "Transferência registrada",
              )
            }
          >
            Registrar transferência
          </Button>
        )}
        {s?.action === "payInvoice" && s.linkToTransactionId && (
          <Button
            size="sm"
            disabled={pending}
            onClick={() => {
              setChosenTx(s.linkToTransactionId!);
              start(async () => {
                const r = await linkAction({
                  entryId,
                  transactionId: s.linkToTransactionId!,
                  acceptDiff: false,
                  confirmedRisk: false,
                });
                if (r.ok) toast.success("Entrada vinculada ao pagamento já lançado");
                else toast.error(r.error);
              });
            }}
          >
            Vincular ao pagamento lançado
          </Button>
        )}
        {s?.action === "payInvoice" && s.invoiceId && !s.linkToTransactionId && (
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              run(
                () =>
                  payInvoiceEntryAction({ entryId, invoiceId: s.invoiceId!, confirmedRisk: false }),
                "Pagamento registrado",
              )
            }
          >
            Registrar pagamento
          </Button>
        )}
        {(!s ||
          s.action === "invoiceShort" ||
          s.action === "transfer" ||
          s.action === "payInvoice") && (
          <Button size="sm" variant="outline" disabled={pending} onClick={openDrawer}>
            Criar
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => run(() => ignoreAction({ entryId }), "Entrada ignorada")}
        >
          Ignorar
        </Button>
      </div>
    </Card>
  );
}
