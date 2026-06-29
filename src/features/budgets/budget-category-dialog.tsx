"use client";

import { CircleDashed, Loader2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { format as formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";
import { loadBudgetCategoryTransactionsAction, type BudgetCategoryTransaction } from "./actions";

export type BudgetDrilldownTarget = {
  categoryId: string;
  includeChildren: boolean;
  title: string;
  totalCents: number;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  month: string; // YYYY-MM-01
  target: BudgetDrilldownTarget | null;
};

export function BudgetCategoryDialog({ open, onOpenChange, month, target }: Props) {
  const [transactions, setTransactions] = useState<BudgetCategoryTransaction[] | null>(null);
  const [isPending, startTransition] = useTransition();

  // Refetch whenever the dialog opens for a (possibly different) row, or the
  // month changes. Closing clears the list so a reopen never flashes stale data.
  useEffect(() => {
    if (!open || !target) {
      setTransactions(null);
      return;
    }
    setTransactions(null);
    startTransition(async () => {
      const result = await loadBudgetCategoryTransactionsAction({
        categoryId: target.categoryId,
        month,
        includeChildren: target.includeChildren,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setTransactions(result.data);
    });
  }, [open, target, month]);

  const count = transactions?.length ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle className="truncate text-base">{target?.title ?? "Categoria"}</DialogTitle>
          <DialogDescription className="flex items-center justify-between gap-2">
            <span>
              {isPending ? "Carregando…" : `${count} ${count === 1 ? "lançamento" : "lançamentos"}`}
            </span>
            {target && (
              <span className="tabular text-foreground font-semibold">
                {formatMoney(target.totalCents)}
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] overflow-y-auto">
          {isPending ? (
            <div className="text-muted-foreground flex items-center justify-center gap-2 py-12 text-sm">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Carregando lançamentos…
            </div>
          ) : count === 0 ? (
            <p className="text-muted-foreground py-12 text-center text-sm">Nenhum lançamento.</p>
          ) : (
            <ul className="divide-border divide-y" role="list">
              {transactions!.map((t) => (
                <li key={t.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="text-muted-foreground tabular w-12 shrink-0 text-xs">
                    {formatBrDate(t.date)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate font-medium">
                      <span className="truncate">
                        {t.description}
                        {t.installmentNumber && t.installmentTotal && (
                          <span className="text-muted-foreground ml-1 text-xs font-normal">
                            ({t.installmentNumber}/{t.installmentTotal})
                          </span>
                        )}
                      </span>
                      {!t.isPaid && (
                        <span
                          className="text-pending inline-flex shrink-0"
                          title="Previsto"
                          aria-label="Previsto"
                        >
                          <CircleDashed className="size-3.5" aria-hidden />
                        </span>
                      )}
                    </p>
                    <p className="text-muted-foreground truncate text-xs">{describeMeta(t)}</p>
                  </div>
                  <span
                    className={cn(
                      "tabular shrink-0 text-sm font-semibold",
                      !t.isPaid && "text-muted-foreground",
                    )}
                  >
                    {formatMoney(t.amountCents)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function describeMeta(t: BudgetCategoryTransaction): string {
  const source = t.cardName ?? t.accountName;
  const parts = [t.categoryName ?? "Sem categoria"];
  if (source) parts.push(source);
  return parts.join(" · ");
}

function formatBrDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${(y ?? "").slice(2)}`;
}
