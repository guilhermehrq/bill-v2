import { z } from "zod";
import {
  createTransactionAction,
  deleteTransactionAction,
  updateTransactionAction,
} from "@/features/transactions/actions";
import { listFormCategoryOptions } from "@/features/transactions/queries";
import type { SplitInput } from "@/features/transactions/split-amounts";
import { format } from "@/lib/money";
import { loadAccountTransaction, ownedAccounts, type AccountTransaction } from "../account-queries";
import { rescaleSplits } from "../splits";
import type { DomainHandler, ProposalItem } from "./types";

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const evidence = { reason: z.string(), evidence: z.string() };

export const accountOperationSchema = z.discriminatedUnion("type", [
  z.object({
    id: z.string(),
    type: z.literal("create"),
    fields: z.object({
      kind: z.enum(["expense", "income"]),
      accountId: uuid,
      description: z.string().trim().min(1),
      amountCents: z.number().int().positive(),
      date,
      categoryId: uuid,
      isPaid: z.boolean(),
    }),
    ...evidence,
  }),
  z.object({
    id: z.string(),
    type: z.literal("transfer"),
    fields: z.object({
      sourceAccountId: uuid,
      destinationAccountId: uuid,
      description: z.string().trim().min(1),
      amountCents: z.number().int().positive(),
      date,
    }),
    ...evidence,
  }),
  z.object({
    id: z.string(),
    type: z.literal("update"),
    transactionId: uuid,
    changes: z.object({
      description: z.string().trim().min(1).optional(),
      amountCents: z.number().int().positive().optional(),
      date: date.optional(),
      isPaid: z.boolean().optional(),
      categoryId: uuid.optional(),
    }),
    ...evidence,
  }),
  z.object({ id: z.string(), type: z.literal("delete"), transactionId: uuid, ...evidence }),
]);
export type AccountOperation = z.infer<typeof accountOperationSchema>;

export const CLOSED_MONTH = "Mês já fechado";

/** Mês anterior ao corrente conta como fechado. `today` e `date` em AAAA-MM-DD. */
export function classifyAccountRisk(dateStr: string, today: string): "normal" | "alert" {
  return dateStr.slice(0, 7) < today.slice(0, 7) ? "alert" : "normal";
}

function todayInSaoPaulo(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

type Before = {
  description: string;
  amountCents: number;
  date: string;
  isPaid: boolean;
  categories: { categoryId: string | null; amountCents: number }[];
};

const sortSplits = (s: Before["categories"]) =>
  JSON.stringify([...s].sort((a, b) => String(a.categoryId).localeCompare(String(b.categoryId))));

function beforeOf(c: AccountTransaction): Before {
  return {
    description: c.description,
    amountCents: c.amountCents,
    date: c.date,
    isPaid: c.isPaid,
    categories: c.categories,
  };
}

function unchanged(before: unknown, c: AccountTransaction): boolean {
  const b = before as Before | null;
  return (
    !!b &&
    b.description === c.description &&
    b.amountCents === c.amountCents &&
    b.date === c.date &&
    b.isPaid === c.isPaid &&
    sortSplits(b.categories) === sortSplits(c.categories)
  );
}

/** Motivo para não mexer neste lançamento pelo chat, ou null se pode. */
function blockReason(c: AccountTransaction): string | null {
  if (c.type === "transfer") return "é uma transferência (altere manualmente)";
  if (c.creditCardId) return "é lançamento de cartão (use a fatura)";
  if (c.installmentNumber !== null || c.installmentOfId !== null || c.recurrenceId !== null) {
    return "faz parte de parcelamento ou recorrência (faça manualmente)";
  }
  return null;
}

const riskOf = (dates: string[], today: string) =>
  dates.some((d) => classifyAccountRisk(d, today) === "alert") ? "alert" : "normal";

/** Domínio "conta": lançamentos em conta e transferências. ctx = {}. */
export const accountDomain: DomainHandler<AccountOperation> = {
  id: "account",

  async build(userId, _ctx, operations) {
    const today = todayInSaoPaulo();
    const options = await listFormCategoryOptions(userId);
    const catNames = new Map(
      options.map((c) => [c.id, c.parentName ? `${c.parentName} › ${c.name}` : c.name]),
    );
    const catTypes = new Map(options.map((c) => [c.id, c.type]));
    const accountIds = [
      ...new Set(
        operations.flatMap((op) =>
          op.type === "create"
            ? [op.fields.accountId]
            : op.type === "transfer"
              ? [op.fields.sourceAccountId, op.fields.destinationAccountId]
              : [],
        ),
      ),
    ];
    const accountNames = await ownedAccounts(userId, accountIds);

    const items: ProposalItem[] = [];
    const notes: string[] = [];
    const skip = (op: AccountOperation, why: string) =>
      notes.push(`Operação ${op.id} descartada: ${why}.`);

    for (const [index, op] of operations.entries()) {
      const id = `item-${index + 1}`;
      const base = { id, domain: "account" as const, reason: op.reason };

      if (op.type === "create") {
        const f = op.fields;
        if (!accountNames.has(f.accountId)) {
          skip(op, "conta não encontrada");
          continue;
        }
        if (!catNames.has(f.categoryId)) {
          skip(op, "categoria desconhecida");
          continue;
        }
        if (catTypes.get(f.categoryId) !== f.kind) {
          skip(op, "o tipo da categoria (receita/despesa) não bate com o do lançamento");
          continue;
        }
        const risk = riskOf([f.date], today);
        items.push({
          ...base,
          action: "create",
          title: f.kind === "income" ? "Lançar receita" : "Lançar despesa",
          lines: [
            `${f.description} · ${format(f.amountCents)} · ${f.date} · ${catNames.get(f.categoryId)} · ${accountNames.get(f.accountId)}${f.isPaid ? "" : " (pendente)"}`,
          ],
          risk,
          riskLabel: risk === "alert" ? CLOSED_MONTH : null,
          op,
          before: null,
        });
        continue;
      }

      if (op.type === "transfer") {
        const f = op.fields;
        if (f.sourceAccountId === f.destinationAccountId) {
          skip(op, "origem e destino precisam ser contas diferentes");
          continue;
        }
        if (!accountNames.has(f.sourceAccountId) || !accountNames.has(f.destinationAccountId)) {
          skip(op, "conta não encontrada");
          continue;
        }
        const risk = riskOf([f.date], today);
        items.push({
          ...base,
          action: "create",
          title: "Transferir",
          lines: [
            `${f.description} · ${format(f.amountCents)} · ${f.date} · ${accountNames.get(f.sourceAccountId)} → ${accountNames.get(f.destinationAccountId)}`,
          ],
          risk,
          riskLabel: risk === "alert" ? CLOSED_MONTH : null,
          op,
          before: null,
        });
        continue;
      }

      const cur = await loadAccountTransaction(userId, op.transactionId);
      if (!cur) {
        skip(op, "lançamento não encontrado");
        continue;
      }
      const blocked = blockReason(cur);
      if (blocked) {
        skip(op, `o lançamento ${blocked}`);
        continue;
      }
      const touchesMoney = op.type === "delete" || op.changes.amountCents !== undefined;
      if (touchesMoney && cur.hasReimbursement) {
        skip(op, "o lançamento tem vínculo de reembolso (faça manualmente)");
        continue;
      }
      if (op.type === "update" && op.changes.categoryId && !catNames.has(op.changes.categoryId)) {
        skip(op, "categoria desconhecida");
        continue;
      }
      if (
        op.type === "update" &&
        op.changes.categoryId &&
        catTypes.get(op.changes.categoryId) !== cur.type
      ) {
        skip(op, "o tipo da categoria (receita/despesa) não bate com o do lançamento");
        continue;
      }

      const dates = [
        cur.date,
        ...(op.type === "update" && op.changes.date ? [op.changes.date] : []),
      ];
      const risk = riskOf(dates, today);
      const was = `${cur.description} · ${format(cur.amountCents)} · ${cur.date}`;
      let lines: string[];
      if (op.type === "delete") {
        lines = [`Remover: ${was}`];
      } else {
        const c = op.changes;
        const parts: string[] = [];
        if (c.description !== undefined) parts.push(`descrição → ${c.description}`);
        if (c.amountCents !== undefined) parts.push(`valor → ${format(c.amountCents)}`);
        if (c.date !== undefined) parts.push(`data → ${c.date}`);
        if (c.isPaid !== undefined)
          parts.push(c.isPaid ? "marcar como pago" : "marcar como pendente");
        if (c.categoryId !== undefined) parts.push(`categoria → ${catNames.get(c.categoryId)}`);
        lines = [`${was} → ${parts.join(", ")}`];
      }
      items.push({
        ...base,
        action: op.type,
        title: op.type === "delete" ? "Apagar" : "Alterar",
        lines,
        risk,
        riskLabel: risk === "alert" ? CLOSED_MONTH : null,
        op,
        before: beforeOf(cur),
      });
    }

    return { items, notes, footer: null };
  },

  async apply(userId, item, confirmRisk) {
    const op = item.op as AccountOperation;
    const today = todayInSaoPaulo();

    if (op.type === "create" || op.type === "transfer") {
      if (!confirmRisk && riskOf([op.fields.date], today) === "alert") {
        return { ok: false, error: `${CLOSED_MONTH}: confirmação necessária` };
      }
      const r =
        op.type === "transfer"
          ? await createTransactionAction({
              type: "transfer",
              sourceAccountId: op.fields.sourceAccountId,
              destinationAccountId: op.fields.destinationAccountId,
              amountCents: op.fields.amountCents,
              description: op.fields.description,
              date: op.fields.date,
              tags: [],
            })
          : await createTransactionAction({
              type: op.fields.kind,
              accountId: op.fields.accountId,
              categories: [
                { categoryId: op.fields.categoryId, amountCents: op.fields.amountCents },
              ],
              isPaid: op.fields.isPaid,
              description: op.fields.description,
              amountCents: op.fields.amountCents,
              date: op.fields.date,
              tags: [],
            });
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    const cur = await loadAccountTransaction(userId, op.transactionId);
    if (!cur) return { ok: false, error: "Lançamento não encontrado" };
    if (!unchanged(item.before, cur)) {
      return { ok: false, error: "O lançamento mudou desde a análise" };
    }
    if (blockReason(cur))
      return { ok: false, error: "Este lançamento não pode ser alterado pelo chat" };
    // Um reembolso pode ter sido vinculado depois da proposta: apagar ou mudar o valor o quebraria.
    if (cur.hasReimbursement && (op.type === "delete" || op.changes.amountCents !== undefined)) {
      return { ok: false, error: "O lançamento tem vínculo de reembolso (faça manualmente)" };
    }
    const dates = [cur.date, ...(op.type === "update" && op.changes.date ? [op.changes.date] : [])];
    if (!confirmRisk && riskOf(dates, today) === "alert") {
      return { ok: false, error: `${CLOSED_MONTH}: confirmação necessária` };
    }

    if (op.type === "delete") {
      const r = await deleteTransactionAction(op.transactionId);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    const c = op.changes;
    const amount = c.amountCents ?? cur.amountCents;
    let categories: SplitInput[] | undefined;
    if (c.categoryId) {
      categories = [{ categoryId: c.categoryId, amountCents: amount }];
    } else if (c.amountCents !== undefined && cur.categories.length > 0) {
      try {
        categories = rescaleSplits(cur.categories, c.amountCents);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Falha ao reescalar divisões" };
      }
    }
    const r = await updateTransactionAction(op.transactionId, {
      ...(c.description !== undefined ? { description: c.description } : {}),
      ...(c.amountCents !== undefined ? { amountCents: c.amountCents } : {}),
      ...(c.date !== undefined ? { date: c.date } : {}),
      ...(c.isPaid !== undefined ? { isPaid: c.isPaid } : {}),
      ...(categories ? { categories } : {}),
      scope: "only",
    });
    return r.ok ? { ok: true } : { ok: false, error: r.error };
  },
};
