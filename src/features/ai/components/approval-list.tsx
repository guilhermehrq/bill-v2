"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { format } from "@/lib/money";
import { applyProposalAction } from "../actions";
import type { OpResult, Selection } from "../apply";
import type { AnalysisSummary } from "../analyze-invoice";
import type { StoredOperation } from "../schemas";

type Props = {
  summary: AnalysisSummary;
  proposalId: string;
  categoryOptions: { id: string; name: string }[];
  onApplied: (results: OpResult[]) => void;
};

type RowState = { selected: boolean; confirmed: boolean; description: string; categoryId: string };

const GROUPS: { type: StoredOperation["type"]; title: string }[] = [
  { type: "delete", title: "Apagar" },
  { type: "update", title: "Alterar" },
  { type: "create", title: "Criar" },
];

function initialState(op: StoredOperation): RowState {
  return {
    // Só "alterar" de fatura normal vem marcado; apagar exige escolha ativa.
    selected: op.risk === "normal" && op.type === "update",
    confirmed: false,
    description: op.type === "create" ? op.fields.description : "",
    categoryId: op.type === "create" ? (op.fields.categoryId ?? "") : "",
  };
}

type Before = { description?: string; amountCents?: number; date?: string } | null;

function describeChange(op: StoredOperation): string {
  const before = op.before as Before;
  const was = before
    ? `${before.description ?? ""} ${format(Math.abs(before.amountCents ?? 0))}`
    : "";
  if (op.type === "delete") return `Remover: ${was}`;
  if (op.type === "update") {
    const c = op.changes;
    const parts: string[] = [];
    if (c.amountCents !== undefined) parts.push(`valor → ${format(c.amountCents)}`);
    if (c.description !== undefined) parts.push(`descrição → ${c.description}`);
    if (c.date !== undefined) parts.push(`data → ${c.date}`);
    if (c.invoiceId !== undefined) parts.push("muda de fatura");
    if (c.isPaid !== undefined) parts.push(c.isPaid ? "marcar como pago" : "marcar como não pago");
    return `${was} → ${parts.join(", ")}`;
  }
  const f = op.fields;
  const parcel = f.installmentNumber ? ` (${f.installmentNumber}/${f.installmentTotal})` : "";
  return `Criar: ${f.date} · ${format(f.amountCents)}${parcel} (${f.kind === "income" ? "receita" : "despesa"})`;
}

export function ApprovalList({ summary, proposalId, categoryOptions, onApplied }: Props) {
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(summary.operations.map((op) => [op.id, initialState(op)])),
  );
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<OpResult[]>([]);

  const patch = (id: string, p: Partial<RowState>) =>
    setRows((r) => ({ ...r, [id]: { ...r[id]!, ...p } }));

  const isComplete = (op: StoredOperation) => {
    if (op.type !== "create") return true;
    const r = rows[op.id]!;
    return r.description.trim() !== "" && r.categoryId !== "";
  };
  const isEffective = (op: StoredOperation) => {
    const r = rows[op.id]!;
    return r.selected && isComplete(op) && (op.risk === "normal" || r.confirmed);
  };

  const effective = summary.operations.filter(isEffective);
  const newTotal = summary.appTotalCents + effective.reduce((acc, op) => acc + op.effectCents, 0);

  function apply() {
    if (pending || effective.length === 0) return;
    const selections: Selection[] = effective.map((op) => {
      const r = rows[op.id]!;
      const sel: Selection = {
        operationId: op.id,
        confirmRisk: op.risk === "alert" && r.confirmed,
      };
      if (op.type === "create") {
        sel.overrides = { description: r.description.trim(), categoryId: r.categoryId };
      }
      return sel;
    });
    setError(null);
    startTransition(async () => {
      const res = await applyProposalAction(proposalId, selections);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setResults(res.results);
      onApplied(res.results);
    });
  }

  const resultFor = (id: string) => results.find((r) => r.operationId === id);

  return (
    <div className="space-y-6">
      {summary.notes.length > 0 && (
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
          {summary.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}

      {summary.operations.length === 0 && (
        <p className="text-sm">Nada a ajustar: a fatura já confere com o PDF.</p>
      )}

      {GROUPS.map(({ type, title }) => {
        const ops = summary.operations.filter((o) => o.type === type);
        if (ops.length === 0) return null;
        return (
          <section key={type} className="space-y-2">
            <h3 className="text-sm font-semibold">
              {title} ({ops.length})
            </h3>
            {ops.map((op) => {
              const r = rows[op.id]!;
              const res = resultFor(op.id);
              return (
                <div key={op.id} className="space-y-2 rounded-md border p-3 text-sm">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Selecionar ${op.id}`}
                      checked={r.selected && isComplete(op)}
                      disabled={!isComplete(op) || pending || res?.ok === true}
                      onChange={(e) => patch(op.id, { selected: e.target.checked })}
                      className="mt-1"
                    />
                    <span className="flex-1">
                      {describeChange(op)}
                      {op.riskLabel && (
                        <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">
                          {op.riskLabel}
                        </span>
                      )}
                    </span>
                  </label>
                  <p className="text-muted-foreground pl-6">
                    {op.reason} — <em>{op.evidence}</em>
                  </p>
                  {op.type === "create" && (
                    <div className="flex flex-wrap gap-2 pl-6">
                      <input
                        aria-label={`Descrição ${op.id}`}
                        placeholder="Descrição"
                        value={r.description}
                        onChange={(e) => patch(op.id, { description: e.target.value })}
                        className="border-input bg-background h-8 rounded-md border px-2"
                      />
                      <select
                        aria-label={`Categoria ${op.id}`}
                        value={r.categoryId}
                        onChange={(e) => patch(op.id, { categoryId: e.target.value })}
                        className="border-input bg-background h-8 rounded-md border px-2"
                      >
                        <option value="">Categoria…</option>
                        {categoryOptions.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {op.risk === "alert" && (
                    <label className="flex items-center gap-2 pl-6 text-amber-900">
                      <input
                        type="checkbox"
                        aria-label={`Confirmar risco ${op.id}`}
                        checked={r.confirmed}
                        disabled={pending}
                        onChange={(e) => patch(op.id, { confirmed: e.target.checked })}
                      />
                      Sei que esta fatura já está fechada/paga
                    </label>
                  )}
                  {res && (
                    <p className={res.ok ? "pl-6 text-green-700" : "text-destructive pl-6"}>
                      {res.ok ? "Aplicada" : res.error}
                    </p>
                  )}
                </div>
              );
            })}
          </section>
        );
      })}

      <div className="space-y-3 border-t pt-3 text-sm">
        <p>
          Fatura vai de <span>{format(summary.appTotalCents)}</span> para{" "}
          <span>{format(newTotal)}</span>
          {summary.statementTotalCents !== null && (
            <>
              ; banco: <span>{format(summary.statementTotalCents)}</span>
            </>
          )}
        </p>
        {error && <p className="text-destructive">{error}</p>}
        <Button onClick={apply} disabled={pending || effective.length === 0}>
          Aplicar selecionadas
        </Button>
      </div>
    </div>
  );
}
