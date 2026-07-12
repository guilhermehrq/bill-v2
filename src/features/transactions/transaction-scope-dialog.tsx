"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type ScopeOption<T extends string> = {
  value: T;
  label: string;
  description?: string;
};

type Props<T extends string> = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  options: ScopeOption<T>[];
  confirmLabel?: string;
  confirmVariant?: "default" | "destructive";
  onConfirm: (value: T) => void;
};

// Diálogo genérico de escopo para operações em grupo (parcelas/recorrência).
// Usado tanto na edição (só esta / esta e as próximas / todas) quanto na
// exclusão de recorrência (só esta / anteriores / futuras / todas).
export function TransactionScopeDialog<T extends string>({
  open,
  onOpenChange,
  title,
  description,
  options,
  confirmLabel = "Confirmar",
  confirmVariant = "default",
  onConfirm,
}: Props<T>) {
  const [value, setValue] = useState<T>(options[0]!.value);

  // Reinicia a seleção sempre que o diálogo é reaberto.
  useEffect(() => {
    if (open) setValue(options[0]!.value);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <div className="flex flex-col gap-2">
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setValue(opt.value)}
                className={cn(
                  "flex items-start gap-3 rounded-md border p-3 text-left transition-colors",
                  selected ? "border-brand bg-accent" : "hover:bg-accent/50",
                )}
                aria-pressed={selected}
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-brand" : "border-muted-foreground/40",
                  )}
                  aria-hidden
                >
                  {selected && <span className="bg-brand size-2 rounded-full" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{opt.label}</span>
                  {opt.description && (
                    <span className="text-muted-foreground block text-xs">{opt.description}</span>
                  )}
                </span>
              </button>
            );
          })}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            onClick={() => {
              onConfirm(value);
              onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
