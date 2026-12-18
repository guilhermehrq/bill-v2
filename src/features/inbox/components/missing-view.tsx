"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { format } from "@/lib/money";
import { confirmMissingDeleteAction, keepMissingAction } from "../actions";
import type { InboxRow } from "../inbox-query";

// Entradas que o banco deixou de informar. Apagar o lançamento do Bill só com confirmação explícita.
export function MissingView({ rows }: { rows: InboxRow[] }) {
  const [pending, start] = useTransition();

  function remove(entryId: string) {
    if (!window.confirm("Apagar o lançamento do Bill? Isso não pode ser desfeito.")) return;
    start(async () => {
      const r = await confirmMissingDeleteAction({ entryId });
      if (r.ok) toast.success("Lançamento apagado");
      else toast.error(r.error);
    });
  }

  function keep(entryId: string) {
    start(async () => {
      const r = await keepMissingAction({ entryId });
      if (r.ok) toast.success("Lançamento mantido");
      else toast.error(r.error);
    });
  }

  if (rows.length === 0) {
    return <p className="text-muted-foreground text-sm">Nenhuma entrada sumiu do banco.</p>;
  }
  return (
    <div className="space-y-3">
      {rows.map((r) => (
        <Card key={r.id} className="space-y-2 p-4">
          <p className="font-medium">
            {r.descriptionRaw} · {format(r.amountCents)}
          </p>
          <p className="text-muted-foreground text-xs">
            O banco não informa mais este item. O lançamento do Bill continua intacto até você
            decidir.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={pending} onClick={() => keep(r.id)}>
              Manter lançamento
            </Button>
            <Button size="sm" variant="destructive" disabled={pending} onClick={() => remove(r.id)}>
              Apagar lançamento
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}
