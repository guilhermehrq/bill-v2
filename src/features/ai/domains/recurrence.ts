import { z } from "zod";
import {
  createRecurrenceAction,
  setRecurrenceActiveAction,
  updateRecurrenceAction,
} from "@/features/recurrences/actions";
import { listFormCategoryOptions } from "@/features/transactions/queries";
import { format } from "@/lib/money";
import { ownedAccounts } from "../account-queries";
import { loadRecurrence, ownedCards, type RecurrenceState } from "../planning-queries";
import { todayInSaoPaulo } from "../today";
import type { DomainHandler, ProposalItem } from "./types";

const realDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Data inválida");
const evidence = { reason: z.string(), evidence: z.string() };

export const recurrenceOperationSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("create"),
    fields: z
      .object({
        description: z.string().trim().min(1),
        amountCents: z.number().int().positive(),
        type: z.enum(["income", "expense"]),
        categoryId: z.string().uuid(),
        accountId: z.string().uuid().optional(),
        creditCardId: z.string().uuid().optional(),
        frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
        interval: z.number().int().min(1).max(24).default(1),
        dayOfMonth: z.number().int().min(1).max(31).optional(),
        dayOfWeek: z.number().int().min(0).max(6).optional(),
        startDate: realDate,
        endDate: realDate.optional(),
        maxOccurrences: z.number().int().positive().optional(),
      })
      .refine((f) => Boolean(f.accountId) !== Boolean(f.creditCardId), {
        message: "Escolha uma conta ou um cartão (não os dois)",
      }),
    ...evidence,
  }),
  z.object({
    id: z.string(),
    type: z.literal("update"),
    recurrenceId: z.string().uuid(),
    changes: z
      .object({
        description: z.string().trim().min(1).optional(),
        amountCents: z.number().int().positive().optional(),
        endDate: realDate.nullable().optional(),
        dayOfMonth: z.number().int().min(1).max(31).optional(),
      })
      .refine((c) => Object.values(c).some((v) => v !== undefined), "Nenhuma mudança informada"),
    ...evidence,
  }),
  z.object({
    id: z.string(),
    type: z.literal("setActive"),
    recurrenceId: z.string().uuid(),
    active: z.boolean(),
    ...evidence,
  }),
]);
export type RecurrenceOperation = z.infer<typeof recurrenceOperationSchema>;

const UNIT: Record<string, string> = {
  daily: "dias",
  weekly: "semanas",
  monthly: "meses",
  yearly: "anos",
};
const WEEKDAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

const FREQUENCY: Record<string, string> = {
  daily: "diária",
  weekly: "semanal",
  monthly: "mensal",
  yearly: "anual",
};

type Before = Omit<RecurrenceState, "id" | "frequency" | "startDate">;
const beforeOf = (r: RecurrenceState): Before => ({
  description: r.description,
  amountCents: r.amountCents,
  endDate: r.endDate,
  dayOfMonth: r.dayOfMonth,
  active: r.active,
});

const sameState = (before: unknown, r: RecurrenceState) => {
  const b = before as Before | null;
  return (
    !!b &&
    b.description === r.description &&
    b.amountCents === r.amountCents &&
    b.endDate === r.endDate &&
    b.dayOfMonth === r.dayOfMonth &&
    b.active === r.active
  );
};

/** Domínio "recorrência": criar, alterar e pausar/reativar. ctx = {}. */
export const recurrenceDomain: DomainHandler<RecurrenceOperation> = {
  id: "recurrence",

  async build(userId, _ctx, operations) {
    const options = await listFormCategoryOptions(userId);
    const categories = new Map(
      options.map((c) => [
        c.id,
        { type: c.type, name: c.parentName ? `${c.parentName} › ${c.name}` : c.name },
      ]),
    );
    const accountIds = operations.flatMap((o) =>
      o.type === "create" && o.fields.accountId ? [o.fields.accountId] : [],
    );
    const cardIds = operations.flatMap((o) =>
      o.type === "create" && o.fields.creditCardId ? [o.fields.creditCardId] : [],
    );
    const accounts = await ownedAccounts(userId, accountIds);
    const cards = await ownedCards(userId, cardIds);

    const items: ProposalItem[] = [];
    const notes: string[] = [];
    const skip = (op: RecurrenceOperation, why: string) =>
      notes.push(`Operação ${op.id} descartada: ${why}.`);

    for (const [index, op] of operations.entries()) {
      const base = {
        id: `item-${index + 1}`,
        domain: "recurrence" as const,
        reason: op.reason,
        risk: "normal" as const,
        riskLabel: null,
      };

      if (op.type === "create") {
        const f = op.fields;
        if (Boolean(f.accountId) === Boolean(f.creditCardId)) {
          skip(op, "escolha uma conta ou um cartão (não os dois)");
          continue;
        }
        if (f.startDate < todayInSaoPaulo()) {
          skip(
            op,
            "a data de início está no passado e o app geraria todos os lançamentos desde lá; use hoje ou uma data futura",
          );
          continue;
        }
        if (f.endDate && f.endDate < f.startDate) {
          skip(op, "a data final é anterior à de início");
          continue;
        }
        if (f.dayOfMonth !== undefined && f.frequency !== "monthly") {
          skip(op, "dia do mês só vale para recorrência mensal");
          continue;
        }
        if (f.dayOfWeek !== undefined && f.frequency !== "weekly") {
          skip(op, "dia da semana só vale para recorrência semanal");
          continue;
        }
        const where = f.accountId ? accounts.get(f.accountId) : cards.get(f.creditCardId ?? "");
        if (!where) {
          skip(op, f.accountId ? "conta não encontrada" : "cartão não encontrado");
          continue;
        }
        const cat = categories.get(f.categoryId);
        if (!cat) {
          skip(op, "categoria desconhecida");
          continue;
        }
        if (cat.type !== f.type) {
          skip(op, "o tipo da categoria (receita/despesa) não bate com o da recorrência");
          continue;
        }
        const every =
          f.interval > 1 ? `a cada ${f.interval} ${UNIT[f.frequency]}` : FREQUENCY[f.frequency];
        const extras = [
          f.dayOfMonth !== undefined ? `dia ${f.dayOfMonth}` : null,
          f.dayOfWeek !== undefined ? WEEKDAYS[f.dayOfWeek] : null,
          f.endDate ? `até ${f.endDate}` : null,
          f.maxOccurrences ? `${f.maxOccurrences} ocorrências` : null,
        ].filter((x): x is string => x !== null);
        items.push({
          ...base,
          action: "create",
          title:
            f.type === "income" ? "Criar recorrência de receita" : "Criar recorrência de despesa",
          lines: [
            `${f.description} · ${format(f.amountCents)} · ${every} · ${cat.name} · ${where} · desde ${f.startDate}${extras.length ? ` · ${extras.join(" · ")}` : ""}`,
            "Ao aprovar, os lançamentos dos próximos 30 dias são gerados na hora.",
          ],
          op,
          before: null,
        });
        continue;
      }

      const cur = await loadRecurrence(userId, op.recurrenceId);
      if (!cur) {
        skip(op, "recorrência não encontrada");
        continue;
      }
      if (op.type === "setActive") {
        if (cur.active === op.active) {
          skip(op, `a recorrência "${cur.description}" já está ${op.active ? "ativa" : "pausada"}`);
          continue;
        }
        items.push({
          ...base,
          action: "update",
          title: op.active ? "Reativar recorrência" : "Pausar recorrência",
          lines: [
            `${op.active ? "Reativar" : "Pausar"}: ${cur.description} · ${format(cur.amountCents)}`,
            op.active
              ? "Ao reativar, os lançamentos do período pausado que ainda não foram gerados passam a ser gerados."
              : "Os lançamentos já gerados continuam na lista; só deixam de ser gerados novos.",
          ],
          op,
          before: beforeOf(cur),
        });
        continue;
      }
      const c = op.changes;
      if (c.dayOfMonth !== undefined && cur.frequency !== "monthly") {
        skip(op, "dia do mês só vale para recorrência mensal");
        continue;
      }
      if (c.endDate && c.endDate < cur.startDate) {
        skip(op, "a data final é anterior à de início");
        continue;
      }
      const parts: string[] = [];
      if (c.description !== undefined) parts.push(`descrição → ${c.description}`);
      if (c.amountCents !== undefined) {
        parts.push(`valor ${format(cur.amountCents)} → ${format(c.amountCents)}`);
      }
      if (c.endDate !== undefined)
        parts.push(c.endDate ? `termina em ${c.endDate}` : "sem data final");
      if (c.dayOfMonth !== undefined) parts.push(`dia do mês → ${c.dayOfMonth}`);
      items.push({
        ...base,
        action: "update",
        title: "Alterar recorrência",
        lines: [
          `${cur.description}: ${parts.join(", ")}`,
          "Lançamentos já gerados não mudam; vale para os próximos.",
        ],
        op,
        before: beforeOf(cur),
      });
    }
    return { items, notes, footer: null };
  },

  async apply(userId, item) {
    const op = item.op as RecurrenceOperation;
    if (op.type === "create") {
      const r = await createRecurrenceAction(op.fields);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }
    const cur = await loadRecurrence(userId, op.recurrenceId);
    if (!cur) return { ok: false, error: "Recorrência não encontrada" };
    if (!sameState(item.before, cur)) {
      return { ok: false, error: "A recorrência mudou desde a análise" };
    }
    const r =
      op.type === "setActive"
        ? await setRecurrenceActiveAction(op.recurrenceId, op.active)
        : await updateRecurrenceAction(
            op.recurrenceId,
            Object.fromEntries(Object.entries(op.changes).filter(([, v]) => v !== undefined)),
          );
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },
};
