"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MoneyInput } from "@/components/ui/money-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SearchableSelect, type SearchableSelectItem } from "@/components/ui/searchable-select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import type { FormCardOption } from "@/features/cards/queries";
import { listInvoicesAction, listOpenInvoicesAction } from "@/features/cards/invoice-actions";
import type { InvoiceNavItem } from "@/features/cards/invoice-queries";
import { createAction as createFromBankEntryAction } from "@/features/inbox/actions";
import { offerAlwaysRule } from "@/features/inbox/components/apply-always-prompt";
import { createRecurrenceAction } from "@/features/recurrences/actions";
import { ChevronDown, Repeat } from "lucide-react";
import { format } from "@/lib/money";
import { cn } from "@/lib/utils";
import {
  createTransactionAction,
  loadReimbursementLinksAction,
  loadTransactionForEditAction,
  saveExpenseReimbursementsAction,
  saveReimbursementAllocationsAction,
  searchReimbursementCandidatesAction,
  updateTransactionAction,
  type ReimbursementCandidate,
} from "./actions";
import { buildCategoryOptions } from "./category-options";
import { useTransactionDrawer } from "./transaction-drawer-store";
import { TransactionScopeDialog, type ScopeOption } from "./transaction-scope-dialog";
import type { UpdateScope, UpdateTransactionInput } from "./schemas";
import type { FormAccountOption, FormCategoryOption, TransactionTypeValue } from "./types";

type Props = {
  accounts: FormAccountOption[];
  cards: FormCardOption[];
  categories: FormCategoryOption[];
};

type PaymentTarget = { kind: "account"; id: string } | { kind: "card"; id: string } | null;

const ACCOUNT_PREFIX = "acc:";
const CARD_PREFIX = "card:";

function encodeTarget(t: PaymentTarget): string | undefined {
  if (!t) return undefined;
  return `${t.kind === "account" ? ACCOUNT_PREFIX : CARD_PREFIX}${t.id}`;
}

function decodeTarget(value: string | null): PaymentTarget {
  if (!value) return null;
  if (value.startsWith(ACCOUNT_PREFIX))
    return { kind: "account", id: value.slice(ACCOUNT_PREFIX.length) };
  if (value.startsWith(CARD_PREFIX)) return { kind: "card", id: value.slice(CARD_PREFIX.length) };
  return null;
}

export function TransactionDrawer({ accounts, cards, categories }: Props) {
  const { open, editingId, defaults, close } = useTransactionDrawer();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const [type, setType] = useState<TransactionTypeValue>(defaults.type ?? "expense");
  const [amountCents, setAmountCents] = useState(0);
  const [description, setDescription] = useState("");
  type SplitRow = { id: string; categoryId: string | null; amountCents: number };
  const [categoryId, setCategoryId] = useState<string | null>(null); // modo simples
  const [splitMode, setSplitMode] = useState(false);
  const [splits, setSplits] = useState<SplitRow[]>([]);
  const [paymentTarget, setPaymentTarget] = useState<PaymentTarget>(
    defaults.accountId
      ? { kind: "account", id: defaults.accountId }
      : defaults.cardId
        ? { kind: "card", id: defaults.cardId }
        : null,
  );
  const [destAccountId, setDestAccountId] = useState<string | null>(
    defaults.destinationAccountId ?? null,
  );
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [isPaid, setIsPaid] = useState(true);
  const [notes, setNotes] = useState("");
  const [installments, setInstallments] = useState(1);
  const [invoiceId, setInvoiceId] = useState<string | null>(null);
  const [openInvoices, setOpenInvoices] = useState<InvoiceNavItem[]>([]);

  // Grupo (parcelamento/recorrência) da transação em edição — define se pergunta o escopo.
  const [groupKind, setGroupKind] = useState<"installment" | "recurring" | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [pendingEditPayload, setPendingEditPayload] = useState<UpdateTransactionInput | null>(null);

  // Recorrência inline (apenas no modo criação, não em edição)
  const [repeatEnabled, setRepeatEnabled] = useState(false);
  const [repeatExpanded, setRepeatExpanded] = useState(false);
  const [repeatFrequency, setRepeatFrequency] = useState<"daily" | "weekly" | "monthly" | "yearly">(
    "monthly",
  );
  const [repeatInterval, setRepeatInterval] = useState(1);
  const [repeatEndDate, setRepeatEndDate] = useState("");

  useEffect(() => {
    if (!open) return;

    if (!editingId) {
      setType(defaults.type ?? "expense");
      setAmountCents(defaults.amountCents ?? 0);
      setDescription(defaults.description ?? "");
      setCategoryId(defaults.categoryId ?? null);
      setSplitMode(false);
      setSplits([]);
      setPaymentTarget(
        defaults.accountId
          ? { kind: "account", id: defaults.accountId }
          : defaults.cardId
            ? { kind: "card", id: defaults.cardId }
            : accounts[0]
              ? { kind: "account", id: accounts[0].id }
              : null,
      );
      setDestAccountId(defaults.destinationAccountId ?? null);
      setDate(defaults.date ?? new Date().toISOString().slice(0, 10));
      setIsPaid(true);
      setNotes(defaults.notes ?? "");
      setInstallments(1);
      setInvoiceId(defaults.invoiceId ?? null);
      setRepeatEnabled(false);
      setRepeatExpanded(false);
      setRepeatFrequency("monthly");
      setRepeatInterval(1);
      setRepeatEndDate("");
      setGroupKind(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setError(null);
    loadTransactionForEditAction(editingId).then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const t = result.data;
      setType(t.type);
      setAmountCents(t.amountCents);
      setDescription(t.description);
      if (t.categories.length > 1) {
        setSplitMode(true);
        setSplits(
          t.categories.map((c) => ({
            id: crypto.randomUUID(),
            categoryId: c.categoryId,
            amountCents: c.amountCents,
          })),
        );
        setCategoryId(null);
      } else {
        setSplitMode(false);
        setCategoryId(t.categories[0]?.categoryId ?? null);
        setSplits([]);
      }
      setPaymentTarget(
        t.accountId
          ? { kind: "account", id: t.accountId }
          : t.creditCardId
            ? { kind: "card", id: t.creditCardId }
            : null,
      );
      setDestAccountId(t.type === "transfer" ? t.transferPairAccountId : null);
      setDate(t.date);
      setIsPaid(t.isPaid);
      setNotes(t.notes ?? "");
      setInvoiceId(t.invoiceId);
      setGroupKind(t.groupKind);
    });

    return () => {
      cancelled = true;
    };
  }, [open, editingId, defaults, accounts]);

  const filteredCategories = useMemo(
    () => categories.filter((c) => c.type === type || type === "transfer"),
    [categories, type],
  );

  const categoryOptions = useMemo<SearchableSelectItem[]>(
    () => [{ value: "none", label: "Sem categoria" }, ...buildCategoryOptions(filteredCategories)],
    [filteredCategories],
  );

  const accountAndCardOptions = useMemo<SearchableSelectItem[]>(
    () => [
      ...accounts.map((a) => ({
        value: `${ACCOUNT_PREFIX}${a.id}`,
        label: a.name,
        group: "Contas",
      })),
      ...cards.map((c) => ({
        value: `${CARD_PREFIX}${c.id}`,
        label: c.name,
        group: "Cartões",
      })),
    ],
    [accounts, cards],
  );

  const sourceAccountOptions = useMemo<SearchableSelectItem[]>(
    () => accounts.map((a) => ({ value: a.id, label: a.name })),
    [accounts],
  );

  const destAccountOptions = useMemo<SearchableSelectItem[]>(
    () =>
      accounts
        .filter((a) => paymentTarget?.kind !== "account" || a.id !== paymentTarget.id)
        .map((a) => ({ value: a.id, label: a.name })),
    [accounts, paymentTarget],
  );

  const invoiceOptions = useMemo<SearchableSelectItem[]>(
    () => [
      ...(editingId ? [] : [{ value: "auto", label: "Automática (pela data)" }]),
      ...openInvoices.map((inv) => ({
        value: inv.id,
        label: formatInvoiceLabel(inv),
      })),
    ],
    [openInvoices, editingId],
  );

  const isCard = paymentTarget?.kind === "card";
  const cardId = isCard ? paymentTarget.id : null;

  useEffect(() => {
    if (!cardId) {
      setOpenInvoices([]);
      setInvoiceId(null);
      return;
    }
    let cancelled = false;
    const action = editingId ? listInvoicesAction : listOpenInvoicesAction;
    action(cardId).then((result) => {
      if (cancelled) return;
      if (result.ok) setOpenInvoices(result.data);
      else setOpenInvoices([]);
    });
    return () => {
      cancelled = true;
    };
  }, [cardId, editingId]);

  function resetFormKeepingTarget() {
    setAmountCents(0);
    setDescription("");
    setCategoryId(null);
    setSplitMode(false);
    setSplits([]);
    setDestAccountId(null);
    setDate(new Date().toISOString().slice(0, 10));
    setIsPaid(true);
    setNotes("");
    setInstallments(1);
    setInvoiceId(null);
    setRepeatEnabled(false);
    setRepeatExpanded(false);
    setRepeatFrequency("monthly");
    setRepeatInterval(1);
    setRepeatEndDate("");
    setError(null);
  }

  function runEdit(payload: UpdateTransactionInput) {
    if (!editingId) return;
    startTransition(async () => {
      const result = await updateTransactionAction(editingId, payload);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success("Transação atualizada");
      close();
    });
  }

  function handleSubmit(opts?: { keepOpen?: boolean }) {
    setError(null);

    if (amountCents <= 0) {
      setError("Valor precisa ser maior que zero");
      return;
    }

    const finalDescription = type === "transfer" ? "Transferência" : description.trim();

    if (type !== "transfer" && !finalDescription) {
      setError("Descreva a transação");
      return;
    }

    if (type === "transfer") {
      if (!paymentTarget || paymentTarget.kind !== "account" || !destAccountId) {
        setError("Transferências só entre contas. Informe origem e destino.");
        return;
      }
      if (paymentTarget.id === destAccountId) {
        setError("Origem e destino precisam ser diferentes");
        return;
      }
    } else if (!paymentTarget) {
      setError("Informe a conta ou cartão");
      return;
    }

    const categories =
      type === "transfer"
        ? []
        : splitMode
          ? splits
              .filter((s) => s.amountCents > 0)
              .map(({ categoryId: cid, amountCents: ac }) => ({ categoryId: cid, amountCents: ac }))
          : [{ categoryId, amountCents }];

    if (type !== "transfer") {
      const sum = categories.reduce((s, c) => s + c.amountCents, 0);
      if (sum !== amountCents) {
        setError("A soma das categorias precisa ser igual ao valor total");
        return;
      }
      if (categories.length > 1 && categories.some((c) => c.categoryId === null)) {
        setError("Escolha uma categoria em cada linha da divisão");
        return;
      }
    }

    if (editingId) {
      const isCardEdit = paymentTarget?.kind === "card";
      const payload: UpdateTransactionInput = {
        description: finalDescription,
        amountCents,
        date,
        ...(type !== "transfer" ? { categories } : {}),
        accountId: paymentTarget?.kind === "account" ? paymentTarget.id : null,
        creditCardId: isCardEdit ? paymentTarget.id : null,
        invoiceId: isCardEdit ? invoiceId : null,
        isPaid,
        notes: notes.trim() || null,
      };
      // Parcela/recorrência: pergunta o escopo antes de aplicar.
      if (groupKind) {
        setPendingEditPayload(payload);
        setScopeOpen(true);
        return;
      }
      runEdit(payload);
      return;
    }

    const keepOpen = opts?.keepOpen ?? false;

    // Aberta pela caixa de entrada: criar liga o lançamento à entrada do banco (e a marca como criada).
    if (defaults.bankEntryId && type !== "transfer") {
      const bankEntryId = defaults.bankEntryId;
      startTransition(async () => {
        const send = (confirmedRisk: boolean) =>
          createFromBankEntryAction({
            entryId: bankEntryId,
            name: finalDescription,
            categories,
            date,
            amountCents,
            ...(paymentTarget!.kind === "card" && invoiceId ? { invoiceId } : {}),
            confirmedRisk,
            notes: notes.trim() || undefined,
            ...(defaults.installments ? { installments: defaults.installments } : {}),
          });
        let result = await send(false);
        // Fatura paga/parcial/vencida: o servidor recusa e diz por quê; só segue com o aceite explícito.
        if (!result.ok && /^Fatura /.test(result.error)) {
          if (!window.confirm(`${result.error}\n\nCriar mesmo assim?`)) return;
          result = await send(true);
        }
        if (!result.ok) {
          setError(result.error);
          return;
        }
        toast.success("Lançamento criado a partir do banco");
        offerAlwaysRule(result.data.learned);
        close();
      });
      return;
    }

    startTransition(async () => {
      if (type === "transfer") {
        const result = await createTransactionAction({
          type: "transfer",
          sourceAccountId: (paymentTarget as { kind: "account"; id: string }).id,
          destinationAccountId: destAccountId!,
          description: finalDescription,
          amountCents,
          date,
          notes: notes.trim() || undefined,
          tags: [],
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        toast.success("Transferência registrada");
        if (keepOpen) resetFormKeepingTarget();
        else close();
        return;
      }

      const isCardExpense =
        paymentTarget!.kind === "card" && type === "expense" && installments > 1;

      const result = await createTransactionAction({
        type,
        accountId: paymentTarget!.kind === "account" ? paymentTarget!.id : null,
        creditCardId: paymentTarget!.kind === "card" ? paymentTarget!.id : null,
        categories,
        invoiceId: paymentTarget!.kind === "card" ? invoiceId : null,
        description: finalDescription,
        amountCents,
        date,
        isPaid,
        notes: notes.trim() || undefined,
        tags: [],
        installmentTotal: isCardExpense ? installments : undefined,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }

      if (repeatEnabled && !isCardExpense) {
        const [yy, mm, dd] = date.split("-").map(Number) as [number, number, number];
        const recResult = await createRecurrenceAction({
          description: finalDescription,
          amountCents,
          type,
          categoryId: splitMode ? null : categoryId,
          accountId: paymentTarget!.kind === "account" ? paymentTarget!.id : null,
          creditCardId: paymentTarget!.kind === "card" ? paymentTarget!.id : null,
          frequency: repeatFrequency,
          interval: repeatInterval,
          dayOfMonth: repeatFrequency === "monthly" ? dd : null,
          dayOfWeek: repeatFrequency === "weekly" ? new Date(yy, mm - 1, dd).getDay() : null,
          startDate: date,
          endDate: repeatEndDate || null,
          // Mark this date as already generated so the worker creates the *next* one.
          lastGeneratedDate: date,
        });
        if (!recResult.ok) {
          // Transaction was created; surface the recurrence error but don't roll back.
          toast.error(`Transação criada, mas a recorrência falhou: ${recResult.error}`);
          close();
          return;
        }
        toast.success("Transação criada e recorrência configurada");
      } else {
        toast.success(
          isCardExpense ? `Parcelamento em ${installments}x registrado` : "Transação criada",
        );
      }
      if (keepOpen) resetFormKeepingTarget();
      else close();
    });
  }

  const editScopeOptions: ScopeOption<UpdateScope>[] =
    groupKind === "installment"
      ? [
          { value: "only", label: "Somente esta parcela" },
          { value: "future", label: "Esta e as próximas parcelas" },
          { value: "all", label: "Todas as parcelas" },
        ]
      : [
          { value: "only", label: "Somente esta ocorrência" },
          { value: "future", label: "Esta e as próximas ocorrências" },
          { value: "all", label: "Todas as ocorrências" },
        ];

  return (
    <>
      <Sheet open={open} onOpenChange={(o) => !o && close()}>
        <SheetContent side="right" className="w-full sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{editingId ? "Editar transação" : "Nova transação"}</SheetTitle>
            <SheetDescription>
              {editingId
                ? "Ajuste os dados da transação."
                : "Registre uma movimentação financeira."}
            </SheetDescription>
          </SheetHeader>

          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4">
            {!editingId && (
              <div className="grid grid-cols-3 gap-1 rounded-md border p-1">
                {(["expense", "income", "transfer"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setType(t)}
                    className={cn(
                      "rounded px-3 py-1.5 text-sm transition-colors",
                      type === t
                        ? t === "income"
                          ? "bg-income text-income-foreground"
                          : t === "expense"
                            ? "bg-expense text-expense-foreground"
                            : "bg-brand text-brand-foreground"
                        : "text-muted-foreground hover:bg-accent",
                    )}
                  >
                    {t === "expense" ? "Despesa" : t === "income" ? "Receita" : "Transferência"}
                  </button>
                ))}
              </div>
            )}

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              <Label htmlFor="amount">Valor *</Label>
              <MoneyInput
                id="amount"
                valueCents={amountCents}
                onChange={setAmountCents}
                className="text-2xl"
                autoFocus
              />
            </div>

            {type !== "transfer" && (
              <div className="space-y-2">
                <Label htmlFor="description">Descrição *</Label>
                <Input
                  id="description"
                  placeholder="Ex: Supermercado Extra"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
            )}

            {type !== "transfer" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="category">Categoria</Label>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground text-xs underline"
                    onClick={() => {
                      if (!splitMode) {
                        setSplits([
                          { id: crypto.randomUUID(), categoryId, amountCents },
                          { id: crypto.randomUUID(), categoryId: null, amountCents: 0 },
                        ]);
                        setSplitMode(true);
                      } else {
                        setSplitMode(false);
                        setCategoryId(splits[0]?.categoryId ?? null);
                      }
                    }}
                  >
                    {splitMode ? "Categoria única" : "Dividir em categorias"}
                  </button>
                </div>

                {!splitMode ? (
                  <SearchableSelect
                    id="category"
                    value={categoryId ?? "none"}
                    onValueChange={(v) => setCategoryId(v === "none" || v === null ? null : v)}
                    items={categoryOptions}
                    placeholder="Sem categoria"
                    searchPlaceholder="Buscar categoria…"
                    emptyMessage="Nenhuma categoria encontrada"
                  />
                ) : (
                  <SplitEditor
                    splits={splits}
                    setSplits={setSplits}
                    totalCents={amountCents}
                    categoryOptions={categoryOptions}
                  />
                )}
              </div>
            )}

            {type === "transfer" ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor="source">De (origem) *</Label>
                  <SearchableSelect
                    id="source"
                    value={paymentTarget?.kind === "account" ? paymentTarget.id : null}
                    onValueChange={(v) => setPaymentTarget(v ? { kind: "account", id: v } : null)}
                    disabled={Boolean(editingId)}
                    items={sourceAccountOptions}
                    placeholder="Selecione a conta de origem"
                    searchPlaceholder="Buscar conta…"
                    emptyMessage="Nenhuma conta encontrada"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="destination">Para (destino) *</Label>
                  <SearchableSelect
                    id="destination"
                    value={destAccountId}
                    onValueChange={(v) => setDestAccountId(v)}
                    disabled={Boolean(editingId)}
                    items={destAccountOptions}
                    placeholder="Selecione a conta de destino"
                    searchPlaceholder="Buscar conta…"
                    emptyMessage="Nenhuma conta encontrada"
                  />
                </div>
                {editingId && (
                  <p className="text-muted-foreground text-xs">
                    As contas de uma transferência são imutáveis. Delete e crie uma nova se precisar
                    trocar.
                  </p>
                )}
              </>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="target">Conta/Cartão *</Label>
                <SearchableSelect
                  id="target"
                  value={encodeTarget(paymentTarget) ?? null}
                  onValueChange={(v) => setPaymentTarget(decodeTarget(v))}
                  items={accountAndCardOptions}
                  placeholder="Selecione conta ou cartão"
                  searchPlaceholder="Buscar conta ou cartão…"
                  emptyMessage="Nada encontrado"
                />
                {isCard && (
                  <p className="text-muted-foreground text-xs">
                    A transação entrará na fatura do mês correto automaticamente.
                  </p>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="date">Data *</Label>
              <Input id="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>

            {isCard && (
              <div className="space-y-2">
                <Label htmlFor="invoice">Fatura</Label>
                <SearchableSelect
                  id="invoice"
                  value={invoiceId ?? "auto"}
                  onValueChange={(v) => setInvoiceId(v === "auto" || v === null ? null : v)}
                  items={invoiceOptions}
                  placeholder="Automática"
                  searchPlaceholder="Buscar fatura…"
                  emptyMessage="Nenhuma fatura encontrada"
                />
                <p className="text-muted-foreground text-xs">
                  {editingId
                    ? "Trocar a fatura move a transação para outro mês de cobrança."
                    : "Em “Automática” o sistema escolhe a fatura pelo dia de fechamento."}
                </p>
              </div>
            )}

            {!editingId && isCard && type === "expense" && (
              <div className="space-y-2">
                <Label htmlFor="installments">Parcelamento</Label>
                <Select
                  value={String(installments)}
                  onValueChange={(v) => setInstallments(Number(v))}
                  items={[
                    { value: "1", label: "À vista" },
                    ...Array.from({ length: 23 }, (_, i) => i + 2).map((n) => ({
                      value: String(n),
                      label: `${n}x`,
                    })),
                  ]}
                >
                  <SelectTrigger id="installments">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-80">
                    <SelectItem value="1">À vista</SelectItem>
                    {Array.from({ length: 23 }, (_, i) => i + 2).map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}x
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {installments > 1 && (
                  <InstallmentPreview
                    installments={installments}
                    amountCents={amountCents}
                    startDate={date}
                  />
                )}
              </div>
            )}

            {type !== "transfer" && !isCard && (
              <div className="flex items-center gap-2">
                <Checkbox
                  id="isPaid"
                  checked={isPaid}
                  onCheckedChange={(checked) => setIsPaid(checked === true)}
                />
                <Label htmlFor="isPaid" className="text-sm font-normal">
                  Já foi paga
                </Label>
              </div>
            )}

            {editingId && type !== "transfer" && (
              <ReimbursementSection
                transactionId={editingId}
                transactionType={type}
                transactionAmountCents={amountCents}
              />
            )}

            {!editingId && type !== "transfer" && (
              <div className="rounded-md border">
                <button
                  type="button"
                  onClick={() => {
                    if (!repeatEnabled) {
                      setRepeatEnabled(true);
                      setRepeatExpanded(true);
                    } else {
                      setRepeatExpanded((v) => !v);
                    }
                  }}
                  className="hover:bg-accent flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm"
                  aria-expanded={repeatExpanded}
                >
                  <Repeat className="size-4" aria-hidden />
                  <span className="flex-1 font-medium">Repetir esta transação</span>
                  {repeatEnabled && (
                    <span className="text-muted-foreground text-xs">
                      {repeatFrequency === "daily"
                        ? "diária"
                        : repeatFrequency === "weekly"
                          ? "semanal"
                          : repeatFrequency === "monthly"
                            ? "mensal"
                            : "anual"}
                      {repeatInterval > 1 && ` · a cada ${repeatInterval}`}
                    </span>
                  )}
                  <ChevronDown
                    className={cn("size-4 transition-transform", repeatExpanded && "rotate-180")}
                    aria-hidden
                  />
                </button>

                {repeatExpanded && (
                  <div className="space-y-3 border-t p-3">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="repeat-enabled"
                        checked={repeatEnabled}
                        onCheckedChange={(v) => setRepeatEnabled(v === true)}
                      />
                      <Label htmlFor="repeat-enabled" className="text-sm font-normal">
                        Gerar próximas ocorrências automaticamente
                      </Label>
                    </div>

                    {repeatEnabled && (
                      <>
                        <div className="grid grid-cols-2 gap-3">
                          <div className="space-y-2">
                            <Label htmlFor="repeat-frequency">Frequência</Label>
                            <Select
                              value={repeatFrequency}
                              onValueChange={(v) => setRepeatFrequency(v as typeof repeatFrequency)}
                              items={[
                                { value: "daily", label: "Diária" },
                                { value: "weekly", label: "Semanal" },
                                { value: "monthly", label: "Mensal" },
                                { value: "yearly", label: "Anual" },
                              ]}
                            >
                              <SelectTrigger id="repeat-frequency">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="daily">Diária</SelectItem>
                                <SelectItem value="weekly">Semanal</SelectItem>
                                <SelectItem value="monthly">Mensal</SelectItem>
                                <SelectItem value="yearly">Anual</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-2">
                            <Label htmlFor="repeat-interval">A cada</Label>
                            <Input
                              id="repeat-interval"
                              type="number"
                              min={1}
                              max={24}
                              value={repeatInterval}
                              onChange={(e) =>
                                setRepeatInterval(Math.max(1, Number(e.target.value) || 1))
                              }
                            />
                          </div>
                        </div>

                        <div className="space-y-2">
                          <Label htmlFor="repeat-end">Termina em (opcional)</Label>
                          <Input
                            id="repeat-end"
                            type="date"
                            value={repeatEndDate}
                            onChange={(e) => setRepeatEndDate(e.target.value)}
                          />
                          <p className="text-muted-foreground text-xs">
                            Em branco = repete indefinidamente. A primeira ocorrência será a
                            transação que você está criando agora.
                          </p>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="notes">Observações</Label>
              <Textarea
                id="notes"
                placeholder="Detalhes adicionais"
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
          </div>

          <SheetFooter className="flex-row flex-wrap justify-end gap-2 border-t">
            <Button type="button" variant="outline" onClick={close}>
              Cancelar
            </Button>
            {!editingId && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => handleSubmit({ keepOpen: true })}
                disabled={isPending}
              >
                {isPending ? "Salvando..." : "Salvar e criar outra"}
              </Button>
            )}
            <Button type="button" onClick={() => handleSubmit()} disabled={isPending}>
              {isPending ? "Salvando..." : "Salvar"}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <TransactionScopeDialog
        open={scopeOpen}
        onOpenChange={setScopeOpen}
        title={groupKind === "installment" ? "Editar parcelamento" : "Editar recorrência"}
        description={
          groupKind === "installment"
            ? "Descrição, categoria, observações e tags são aplicadas às parcelas escolhidas. Valor e data de cada parcela permanecem."
            : "As alterações são aplicadas às ocorrências escolhidas e à regra da recorrência (para as futuras)."
        }
        options={editScopeOptions}
        confirmLabel="Salvar"
        onConfirm={(scope) => {
          if (pendingEditPayload) runEdit({ ...pendingEditPayload, scope });
          setPendingEditPayload(null);
        }}
      />
    </>
  );
}

function formatInvoiceLabel(inv: InvoiceNavItem): string {
  const [y, m] = inv.referenceMonth.split("-").map(Number) as [number, number, number];
  const names = [
    "jan",
    "fev",
    "mar",
    "abr",
    "mai",
    "jun",
    "jul",
    "ago",
    "set",
    "out",
    "nov",
    "dez",
  ];
  const month = names[m - 1] ?? String(m).padStart(2, "0");
  const statusLabel = INVOICE_STATUS_LABEL_LOWER[inv.status];
  return `${month}/${String(y).slice(-2)} · ${statusLabel}`;
}

const INVOICE_STATUS_LABEL_LOWER: Record<InvoiceNavItem["status"], string> = {
  paid: "paga",
  partial: "parcial",
  current: "atual",
  future: "futura",
  overdue: "vencida",
};

type SplitEditorRow = { id: string; categoryId: string | null; amountCents: number };

function SplitEditor({
  splits,
  setSplits,
  totalCents,
  categoryOptions,
}: {
  splits: SplitEditorRow[];
  setSplits: (s: SplitEditorRow[]) => void;
  totalCents: number;
  categoryOptions: SearchableSelectItem[];
}) {
  const assigned = splits.reduce((s, x) => s + x.amountCents, 0);
  const remaining = totalCents - assigned;
  const update = (id: string, patch: Partial<SplitEditorRow>) =>
    setSplits(splits.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  return (
    <div className="space-y-2">
      {splits.map((s) => (
        <div key={s.id} className="flex items-center gap-2">
          <div className="flex-1">
            <SearchableSelect
              value={s.categoryId ?? "none"}
              onValueChange={(v) =>
                update(s.id, { categoryId: v === "none" || v === null ? null : v })
              }
              items={categoryOptions}
              placeholder="Categoria"
              searchPlaceholder="Buscar categoria…"
              emptyMessage="Nenhuma categoria encontrada"
            />
          </div>
          <div className="w-32">
            <MoneyInput
              valueCents={s.amountCents}
              onChange={(v) => update(s.id, { amountCents: v })}
            />
          </div>
          {splits.length > 2 && (
            <button
              type="button"
              className="text-muted-foreground text-xs"
              aria-label="Remover"
              onClick={() => setSplits(splits.filter((r) => r.id !== s.id))}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between text-xs">
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground underline"
          onClick={() =>
            setSplits([...splits, { id: crypto.randomUUID(), categoryId: null, amountCents: 0 }])
          }
        >
          + Adicionar categoria
        </button>
        <span className={cn(remaining === 0 ? "text-income" : "text-expense")}>
          {remaining === 0 ? "Fechado" : `Restante: ${format(remaining)}`}
          {remaining !== 0 && splits.length > 0 && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() =>
                update(splits[splits.length - 1]!.id, {
                  amountCents: splits[splits.length - 1]!.amountCents + remaining,
                })
              }
            >
              jogar na última
            </button>
          )}
        </span>
      </div>
    </div>
  );
}

type ReimbRow = {
  id: string;
  otherTransactionId: string | null;
  otherLabel: string | null;
  categoryId: string | null;
  categoryName: string | null;
  amountCents: number;
};

// Adaptive reimbursement linker. On an expense it links incoming reimbursements
// (abating one of the expense's categories); on a reimbursement income it links
// the expenses it covers (and which category of each). Loads and saves its own
// data, independent of the main transaction form.
function ReimbursementSection({
  transactionId,
  transactionType,
  transactionAmountCents,
}: {
  transactionId: string;
  transactionType: TransactionTypeValue;
  transactionAmountCents: number;
}) {
  const isExpenseSide = transactionType === "expense";
  const candidateType = isExpenseSide ? "income" : "expense";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<ReimbRow[]>([]);
  const [ownCategories, setOwnCategories] = useState<
    { categoryId: string | null; categoryName: string | null }[]
  >([]);
  const [candidates, setCandidates] = useState<ReimbursementCandidate[]>([]);
  const [saving, startSaving] = useTransition();

  function load() {
    setLoading(true);
    loadReimbursementLinksAction(transactionId).then((res) => {
      if (!res.ok) {
        setError(res.error);
        setLoading(false);
        return;
      }
      setOwnCategories(res.data.ownCategories);
      setRows(
        res.data.links.map((l) => ({
          id: crypto.randomUUID(),
          otherTransactionId: l.otherTransactionId,
          otherLabel: `${l.otherDescription} · ${l.otherDate} · ${format(l.otherAmountCents)}`,
          categoryId: l.categoryId,
          categoryName: l.categoryName,
          amountCents: l.amountCents,
        })),
      );
      setLoading(false);
    });
  }

  useEffect(() => {
    load();
    searchReimbursementCandidatesAction({ forType: candidateType }).then((res) => {
      if (res.ok) setCandidates(res.data);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactionId, candidateType]);

  const candidateById = useMemo(() => new Map(candidates.map((c) => [c.id, c])), [candidates]);
  const candidateItems = useMemo<SearchableSelectItem[]>(() => {
    const items = candidates.map((c) => ({
      value: c.id,
      label: `${c.description} · ${c.date} · ${format(c.amountCents)}`,
    }));
    // Preserve already-linked counterparts that fall outside the candidate window.
    const known = new Set(items.map((i) => i.value));
    for (const r of rows) {
      if (r.otherTransactionId && !known.has(r.otherTransactionId)) {
        items.push({ value: r.otherTransactionId, label: r.otherLabel ?? r.otherTransactionId });
        known.add(r.otherTransactionId);
      }
    }
    return items;
  }, [candidates, rows]);

  const ownCategoryItems = useMemo<SearchableSelectItem[]>(
    () =>
      ownCategories.map((c) => ({
        value: c.categoryId ?? "none",
        label: c.categoryName ?? "Sem categoria",
      })),
    [ownCategories],
  );

  function rowCategoryItems(row: ReimbRow): SearchableSelectItem[] {
    if (isExpenseSide) return ownCategoryItems;
    const cand = row.otherTransactionId ? candidateById.get(row.otherTransactionId) : undefined;
    const items = (cand?.categories ?? []).map((c) => ({
      value: c.categoryId ?? "none",
      label: c.categoryName ?? "Sem categoria",
    }));
    // Preserve a saved category even if its expense isn't in the loaded candidates.
    if (!items.some((i) => i.value === (row.categoryId ?? "none"))) {
      items.push({ value: row.categoryId ?? "none", label: row.categoryName ?? "Sem categoria" });
    }
    return items;
  }

  const update = (id: string, patch: Partial<ReimbRow>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const addRow = () =>
    setRows((rs) => [
      ...rs,
      {
        id: crypto.randomUUID(),
        otherTransactionId: null,
        otherLabel: null,
        categoryId: null,
        categoryName: null,
        amountCents: 0,
      },
    ]);
  const removeRow = (id: string) => setRows((rs) => rs.filter((r) => r.id !== id));

  const allocated = rows.reduce((s, r) => s + r.amountCents, 0);

  function handleSave() {
    setError(null);
    const valid = rows.filter((r) => r.otherTransactionId && r.amountCents > 0);
    startSaving(async () => {
      const res = isExpenseSide
        ? await saveExpenseReimbursementsAction({
            expenseTransactionId: transactionId,
            links: valid.map((r) => ({
              reimbursementTransactionId: r.otherTransactionId!,
              categoryId: r.categoryId,
              amountCents: r.amountCents,
            })),
          })
        : await saveReimbursementAllocationsAction({
            reimbursementTransactionId: transactionId,
            allocations: valid.map((r) => ({
              expenseTransactionId: r.otherTransactionId!,
              categoryId: r.categoryId,
              amountCents: r.amountCents,
            })),
          });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success("Reembolsos atualizados");
      load();
    });
  }

  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex items-center justify-between">
        <Label>{isExpenseSide ? "Reembolsado por" : "Reembolsa as despesas"}</Label>
        <span className="text-muted-foreground text-xs">
          {isExpenseSide
            ? `líquido ${format(Math.max(0, transactionAmountCents - allocated))}`
            : `alocado ${format(allocated)} de ${format(transactionAmountCents)} · sobra ${format(Math.max(0, transactionAmountCents - allocated))}`}
        </span>
      </div>

      {error && <p className="text-expense text-xs">{error}</p>}

      {loading ? (
        <p className="text-muted-foreground text-xs">Carregando…</p>
      ) : (
        <>
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-2">
              <div className="flex-1">
                <SearchableSelect
                  value={r.otherTransactionId}
                  onValueChange={(v) => update(r.id, { otherTransactionId: v })}
                  items={candidateItems}
                  placeholder={isExpenseSide ? "Reembolso (entrada)…" : "Despesa…"}
                  searchPlaceholder="Buscar…"
                  emptyMessage="Nada encontrado"
                />
              </div>
              <div className="w-36">
                <SearchableSelect
                  value={r.categoryId ?? "none"}
                  onValueChange={(v) =>
                    update(r.id, { categoryId: v === "none" || v === null ? null : v })
                  }
                  items={rowCategoryItems(r)}
                  placeholder="Categoria"
                  searchPlaceholder="Categoria…"
                  emptyMessage="Sem categorias"
                />
              </div>
              <div className="w-28">
                <MoneyInput
                  valueCents={r.amountCents}
                  onChange={(v) => update(r.id, { amountCents: v })}
                />
              </div>
              <button
                type="button"
                className="text-muted-foreground text-xs"
                aria-label="Remover"
                onClick={() => removeRow(r.id)}
              >
                ✕
              </button>
            </div>
          ))}

          <div className="flex items-center justify-between">
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground text-xs underline"
              onClick={addRow}
            >
              + Adicionar
            </button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleSave}
              disabled={saving}
            >
              {saving ? "Salvando…" : "Salvar reembolsos"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function InstallmentPreview({
  installments,
  amountCents,
  startDate,
}: {
  installments: number;
  amountCents: number;
  startDate: string;
}) {
  if (amountCents <= 0) {
    return (
      <p className="text-muted-foreground text-xs">
        {installments}x — preencha o valor para ver a prévia.
      </p>
    );
  }
  const totalCents = amountCents;
  const base = Math.floor(totalCents / installments);
  const remainder = totalCents - base * installments;
  const firstCents = remainder > 0 ? base + 1 : base;
  const rest = base;

  const [y, m, d] = startDate.split("-").map(Number) as [number, number, number];
  const firstDate = new Date(y, m - 1, d);
  const lastDate = new Date(y, m - 1 + (installments - 1), d);

  const pt = (date: Date) =>
    `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getFullYear()).slice(-2)}`;

  const equal = remainder === 0;
  const valueLabel = equal
    ? `${installments}× R$ ${(rest / 100).toFixed(2).replace(".", ",")}`
    : `1× R$ ${(firstCents / 100).toFixed(2).replace(".", ",")} + ${installments - 1}× R$ ${(rest / 100).toFixed(2).replace(".", ",")}`;

  return (
    <p className="text-muted-foreground text-xs">
      {valueLabel} · primeira em {pt(firstDate)}, última em {pt(lastDate)}.
    </p>
  );
}
