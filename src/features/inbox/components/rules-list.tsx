"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { deleteRuleAction, updateRuleAction } from "../rules-actions";
import type { RuleRecord } from "../rules";

type Option = { id: string; name: string };

// Regras "aplicar sempre": nome e categoria do Bill para uma descrição do banco.
export function RulesList({ rules, categories }: { rules: RuleRecord[]; categories: Option[] }) {
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const catName = (id: string | null) =>
    categories.find((c) => c.id === id)?.name ?? "sem categoria";

  function save(id: string) {
    start(async () => {
      const r = await updateRuleAction({ id, displayName: name });
      if (r.ok) {
        toast.success("Regra atualizada");
        setEditing(null);
      } else toast.error(r.error);
    });
  }

  function remove(id: string) {
    if (!window.confirm("Excluir esta regra?")) return;
    start(async () => {
      const r = await deleteRuleAction({ id });
      if (r.ok) toast.success("Regra excluída");
      else toast.error(r.error);
    });
  }

  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-medium">Regras “aplicar sempre”</h2>
      {rules.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          Nenhuma regra ainda. Ao criar uma entrada mudando o nome ou a categoria sugeridos, o Bill
          oferece guardar a regra.
        </p>
      ) : (
        <ul className="space-y-2">
          {rules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <span className="font-mono text-xs">{r.matchKey}</span>
                <span className="text-muted-foreground">
                  {" "}
                  → {r.displayName} · {catName(r.categoryId)} · {r.hits} usos
                </span>
              </div>
              {editing === r.id ? (
                <div className="flex gap-2">
                  <Input
                    aria-label="Novo nome"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <Button size="sm" disabled={pending || !name.trim()} onClick={() => save(r.id)}>
                    Salvar
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    Cancelar
                  </Button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditing(r.id);
                      setName(r.displayName);
                    }}
                  >
                    Editar
                  </Button>
                  <Button size="sm" variant="ghost" disabled={pending} onClick={() => remove(r.id)}>
                    Excluir
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
