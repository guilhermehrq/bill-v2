"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  addConnectionAction,
  confirmRenewalAction,
  listPluggyAccountsAction,
  renewConnectionAction,
  runSyncNowAction,
  saveMappingAction,
} from "../actions";
import type { ConnectionOverview } from "../overview";
import { ExpiryAlert } from "./expiry-alert";

type Option = { id: string; name: string };
type PluggyAcc = { id: string; type: "BANK" | "CREDIT"; label: string };
type RenewState = {
  newItemId: string;
  needs: { pluggyAccountId: string; candidates: { id: string; label: string }[] }[];
  choices: Record<string, string>;
};

const selectClass =
  "border-input bg-background h-8 w-full rounded-lg border px-2 text-sm outline-none focus-visible:ring-2";

function fmt(d: Date | string | null) {
  return d ? new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "nunca";
}

export function ConnectionsView({
  connections,
  accounts,
  cards,
}: {
  connections: ConnectionOverview[];
  accounts: Option[];
  cards: Option[];
}) {
  const [pending, start] = useTransition();
  const [itemId, setItemId] = useState("");

  function run<T extends { ok: boolean }>(
    fn: () => Promise<T>,
    ok: string,
    after?: (r: T) => void,
  ) {
    start(async () => {
      const r = await fn();
      if (r.ok) {
        toast.success(ok);
        after?.(r);
      } else toast.error((r as unknown as { error: string }).error);
    });
  }

  return (
    <div className="space-y-6">
      <Card className="space-y-3 p-4">
        <h2 className="font-medium">Como conectar</h2>
        <ol className="text-muted-foreground list-decimal space-y-1 pl-5 text-sm">
          <li>Abra meu.pluggy.ai e conecte o banco (Nubank, Itaú…).</li>
          <li>No dashboard do Meu Pluggy, copie o itemId da conexão.</li>
          <li>
            Cole abaixo, ligue cada conta ou cartão a um destino do Bill e escolha a data de corte.
          </li>
        </ol>
        <div className="flex gap-2">
          <Input
            placeholder="itemId do Meu Pluggy"
            value={itemId}
            onChange={(e) => setItemId(e.target.value)}
            aria-label="itemId do Meu Pluggy"
          />
          <Button
            disabled={pending || itemId.trim().length < 8}
            onClick={() =>
              run(
                () => addConnectionAction({ itemId }),
                "Conexão adicionada",
                () => setItemId(""),
              )
            }
          >
            Adicionar
          </Button>
        </div>
      </Card>

      {connections.map((c) => (
        <ConnectionCard
          key={c.id}
          conn={c}
          accounts={accounts}
          cards={cards}
          pending={pending}
          run={run}
        />
      ))}

      {connections.length > 0 && (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() => run(() => runSyncNowAction(), "Busca concluída")}
        >
          Buscar agora
        </Button>
      )}
    </div>
  );
}

function ConnectionCard({
  conn,
  accounts,
  cards,
  pending,
  run,
}: {
  conn: ConnectionOverview;
  accounts: Option[];
  cards: Option[];
  pending: boolean;
  run: <T extends { ok: boolean }>(
    fn: () => Promise<T>,
    ok: string,
    after?: (r: T) => void,
  ) => void;
}) {
  const [pluggyAccounts, setPluggyAccounts] = useState<PluggyAcc[] | null>(null);
  const [form, setForm] = useState<Record<string, { target: string; cutoff: string }>>({});
  const [newItem, setNewItem] = useState("");
  const [renew, setRenew] = useState<RenewState | null>(null);

  const mapped = new Map(conn.mappings.map((m) => [m.pluggyAccountId, m]));

  return (
    <Card className="space-y-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{conn.institutionName}</h3>
          <p className="text-muted-foreground text-sm">
            Última busca: {fmt(conn.lastSyncAt)} · {conn.pending} na caixa de entrada ·{" "}
            {conn.status === "active"
              ? "ativa"
              : conn.status === "expired"
                ? "expirada"
                : "com erro"}
          </p>
          {conn.lastError && <p className="text-destructive text-sm">{conn.lastError}</p>}
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() =>
            run(
              () => listPluggyAccountsAction(conn.id),
              "Contas carregadas",
              (r) => {
                const data = (r as unknown as { data: PluggyAcc[] }).data;
                setPluggyAccounts(data);
              },
            )
          }
        >
          Contas do item
        </Button>
      </div>

      <ExpiryAlert daysToExpire={conn.daysToExpire} expired={conn.status === "expired"} />

      {pluggyAccounts && (
        <div className="space-y-3">
          {pluggyAccounts.map((pa) => {
            const options = pa.type === "BANK" ? accounts : cards;
            const m = mapped.get(pa.id);
            const f = form[pa.id] ?? {
              target: m ? (m.targetType === "ignore" ? "ignore" : (m.targetId ?? "")) : "",
              cutoff: m?.cutoffDate ?? "",
            };
            return (
              <div
                key={pa.id}
                className="grid gap-2 md:grid-cols-[1fr_1fr_9rem_auto] md:items-center"
              >
                <span className="text-sm">
                  {pa.label}{" "}
                  <span className="text-muted-foreground">
                    ({pa.type === "BANK" ? "conta" : "cartão"})
                  </span>
                </span>
                <select
                  className={selectClass}
                  aria-label={`Destino de ${pa.label}`}
                  value={f.target}
                  onChange={(e) => setForm({ ...form, [pa.id]: { ...f, target: e.target.value } })}
                >
                  <option value="">Escolha o destino…</option>
                  <option value="ignore">Não importar</option>
                  {options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                    </option>
                  ))}
                </select>
                <Input
                  type="date"
                  aria-label={`Data de corte de ${pa.label}`}
                  value={f.cutoff}
                  onChange={(e) => setForm({ ...form, [pa.id]: { ...f, cutoff: e.target.value } })}
                />
                <Button
                  size="sm"
                  disabled={pending || !f.target}
                  onClick={() =>
                    run(
                      () =>
                        saveMappingAction({
                          connectionId: conn.id,
                          pluggyAccountId: pa.id,
                          target:
                            f.target === "ignore"
                              ? "ignore"
                              : { type: pa.type === "BANK" ? "account" : "card", id: f.target },
                          ...(f.cutoff ? { cutoffDate: f.cutoff } : {}),
                        }),
                      "Mapeamento salvo",
                    )
                  }
                >
                  Salvar
                </Button>
              </div>
            );
          })}
          <p className="text-muted-foreground text-xs">
            Nada anterior à data de corte é lido nem alterado. Sem data, vale o dia 1 do mês atual.
          </p>
        </div>
      )}

      <div className="space-y-2 border-t pt-3">
        <p className="text-sm font-medium">Renovar</p>
        <div className="flex gap-2">
          <Input
            placeholder="novo itemId"
            value={newItem}
            onChange={(e) => setNewItem(e.target.value)}
            aria-label="Novo itemId"
          />
          <Button
            variant="outline"
            disabled={pending || newItem.trim().length < 8}
            onClick={() =>
              run(
                () => renewConnectionAction({ connectionId: conn.id, newItemId: newItem }),
                "Confira a renovação",
                (r) => {
                  const data = (
                    r as unknown as { data: { needsConfirmation: RenewState["needs"] } }
                  ).data;
                  setRenew({ newItemId: newItem, needs: data.needsConfirmation, choices: {} });
                },
              )
            }
          >
            Renovar
          </Button>
        </div>
        {renew && (
          <div className="space-y-2">
            {renew.needs.length === 0 && (
              <p className="text-sm">
                Todas as contas foram reconhecidas. Confirme para trocar o item.
              </p>
            )}
            {renew.needs.map((n) => (
              <div key={n.pluggyAccountId} className="flex items-center gap-2 text-sm">
                <span className="w-1/2">Conta antiga {n.pluggyAccountId.slice(0, 6)}…</span>
                <select
                  className={selectClass}
                  value={renew.choices[n.pluggyAccountId] ?? ""}
                  onChange={(e) =>
                    setRenew({
                      ...renew,
                      choices: { ...renew.choices, [n.pluggyAccountId]: e.target.value },
                    })
                  }
                >
                  <option value="">Escolha a conta nova…</option>
                  {n.candidates.map((cand) => (
                    <option key={cand.id} value={cand.id}>
                      {cand.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
            <Button
              disabled={pending || renew.needs.some((n) => !renew.choices[n.pluggyAccountId])}
              onClick={() =>
                run(
                  () =>
                    confirmRenewalAction({
                      connectionId: conn.id,
                      newItemId: renew.newItemId,
                      choices: Object.entries(renew.choices).map(([oldId, newId]) => ({
                        oldPluggyAccountId: oldId,
                        newPluggyAccountId: newId,
                      })),
                    }),
                  "Conexão renovada",
                  () => {
                    setRenew(null);
                    setNewItem("");
                  },
                )
              }
            >
              Confirmar renovação
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
