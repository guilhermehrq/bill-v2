"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { format } from "@/lib/money";
import { applyChangeAction, keepAsIsAction } from "../actions";
import type { InboxRow } from "../inbox-query";

type Change = { date?: string; amountCents?: number; descriptionRaw?: string };
const day = (iso: string) => iso.split("-").reverse().join("/");

function Diff({ before, after }: { before: Change; after: Change }) {
  const lines: string[] = [];
  if (before.amountCents !== after.amountCents && after.amountCents !== undefined) {
    lines.push(`Valor: ${format(before.amountCents ?? 0)} → ${format(after.amountCents)}`);
  }
  if (before.date !== after.date && after.date) {
    lines.push(`Data: ${before.date ? day(before.date) : "—"} → ${day(after.date)}`);
  }
  if (before.descriptionRaw !== after.descriptionRaw && after.descriptionRaw) {
    lines.push(`Descrição: ${before.descriptionRaw ?? "—"} → ${after.descriptionRaw}`);
  }
  return (
    <ul className="text-sm">
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}

// Entradas já resolvidas que o banco alterou depois. O Bill só muda se o usuário aplicar.
export function ChangedView({ rows }: { rows: InboxRow[] }) {
  const [pending, start] = useTransition();

  function apply(entryId: string) {
    start(async () => {
      let r = await applyChangeAction({ entryId });
      // Fatura paga/parcial/vencida pede confirmação extra (o servidor responde com o aviso).
      if (!r.ok && /^Fatura /.test(r.error)) {
        if (window.confirm(`${r.error}\n\nAplicar mesmo assim?`)) {
          r = await applyChangeAction({ entryId, confirmedRisk: true });
        } else return;
      }
      if (r.ok) toast.success("Mudança aplicada ao lançamento");
      else toast.error(r.error);
    });
  }

  function keep(entryId: string) {
    start(async () => {
      const r = await keepAsIsAction({ entryId });
      if (r.ok) toast.success("Lançamento mantido como está");
      else toast.error(r.error);
    });
  }

  if (rows.length === 0) {
    return <p className="text-muted-foreground text-sm">Nada foi alterado pelo banco.</p>;
  }
  return (
    <div className="space-y-3">
      {rows.map((r) => (
        <Card key={r.id} className="space-y-2 p-4">
          <p className="font-medium">{r.descriptionRaw}</p>
          <Diff before={(r.changeBefore ?? {}) as Change} after={(r.changeAfter ?? {}) as Change} />
          <div className="flex gap-2">
            <Button size="sm" disabled={pending} onClick={() => apply(r.id)}>
              Aplicar ao lançamento
            </Button>
            <Button size="sm" variant="outline" disabled={pending} onClick={() => keep(r.id)}>
              Manter como está
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}
