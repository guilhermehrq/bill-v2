"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { format } from "@/lib/money";
import { confirmBatchAction, previewBatchAction } from "../actions";
import type { BatchPreview } from "../batch";

const SHOWN = 8;

export function BatchDialog() {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [result, setResult] = useState<{
    applied: number;
    skipped: { entryId: string; reason: string }[];
  } | null>(null);
  const [pending, start] = useTransition();

  function show() {
    setOpen(true);
    setPreview(null);
    setResult(null);
    start(async () => {
      const r = await previewBatchAction();
      if (r.ok) setPreview(r.data);
      else toast.error(r.error);
    });
  }

  function confirm() {
    if (!preview) return;
    start(async () => {
      const r = await confirmBatchAction({
        entryIds: preview.items.map((i) => i.entryId),
        expected: { count: preview.count, totalCents: preview.totalCents },
      });
      if (r.ok) {
        setResult(r.data);
        toast.success(`${r.data.applied} entradas resolvidas`);
      } else {
        toast.error(r.error);
        // A lista mudou: recarrega o que o servidor considera elegível agora.
        const again = await previewBatchAction();
        if (again.ok) setPreview(again.data);
      }
    });
  }

  return (
    <>
      <Button variant="outline" onClick={show}>
        Aprovar em lote
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Aprovar em lote</DialogTitle>
            <DialogDescription>
              Só entram itens de confiança alta, sem diferença de valor ou data e sem fatura paga,
              parcial ou vencida. Pagamentos de fatura e estornos ficam para revisão individual.
            </DialogDescription>
          </DialogHeader>

          {result ? (
            <div className="space-y-2 text-sm">
              <p>{result.applied} entradas resolvidas.</p>
              {result.skipped.length > 0 && (
                <>
                  <p className="font-medium">{result.skipped.length} ficaram de fora:</p>
                  <ul className="text-muted-foreground list-disc pl-5">
                    {result.skipped.map((s) => (
                      <li key={s.entryId}>{s.reason}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          ) : !preview ? (
            <p className="text-muted-foreground text-sm">Calculando…</p>
          ) : preview.count === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nada elegível para aprovar em lote agora.
            </p>
          ) : (
            <div className="space-y-2 text-sm">
              <p>
                <strong>{preview.count}</strong> itens, somando{" "}
                <strong>{format(preview.totalCents)}</strong>.
              </p>
              <ul className="text-muted-foreground list-disc space-y-0.5 pl-5">
                {preview.items.slice(0, SHOWN).map((i) => (
                  <li key={i.entryId}>{i.label}</li>
                ))}
              </ul>
              {preview.count > SHOWN && (
                <p className="text-muted-foreground">e mais {preview.count - SHOWN}…</p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {result ? "Fechar" : "Cancelar"}
            </Button>
            {!result && (
              <Button disabled={pending || !preview || preview.count === 0} onClick={confirm}>
                Aprovar {preview?.count ?? 0} itens
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
