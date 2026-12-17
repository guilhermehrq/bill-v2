import { tool, type Tool } from "ai";
import { z } from "zod";
import { loadBudgetsOverview } from "@/features/budgets/queries";
import { getInvoiceByMonth, listInvoicesForCard } from "@/features/cards/invoice-queries";
import { listFormCardOptions } from "@/features/cards/queries";
import { listGoals } from "@/features/goals/queries";
import { listRecurrences } from "@/features/recurrences/queries";
import { getUserSettings } from "@/features/settings/queries";
import { listFormAccountOptions, listFormCategoryOptions } from "@/features/transactions/queries";
import { searchTransactions } from "@/features/transactions/list-queries";

const MAX_ROWS = 100;
const MAX_PAGES = 20;
const PERIOD_MAX_ROWS = 2500;
const PERIOD_MAX_PAGES = 120;

type Row = Awaited<ReturnType<typeof searchTransactions>>["items"][number];

async function fetchRows(
  userId: string,
  filters: Parameters<typeof searchTransactions>[1],
  limit: number,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 0; page < MAX_PAGES && rows.length < limit; page++) {
    const res = await searchTransactions(userId, filters, page);
    rows.push(...res.items);
    if (!res.hasMore) break;
  }
  return rows.slice(0, limit);
}

const signed = (r: { type: string; amountCents: number }) =>
  r.type === "income" ? -r.amountCents : r.amountCents;

/** Ferramentas somente leitura; o userId vem sempre da closure, nunca do modelo. */
export function buildReadTools(userId: string): Record<string, Tool> {
  return {
    buscarTransacoes: tool({
      description:
        "Busca lançamentos do usuário por fatura, período ou texto. Valores em centavos (despesa positiva, receita negativa).",
      inputSchema: z.object({
        invoiceId: z.string().uuid().optional(),
        from: z.string().optional(),
        to: z.string().optional(),
        text: z.string().optional(),
        limit: z.number().int().positive().optional(),
      }),
      execute: async ({ invoiceId, from, to, text, limit }) => {
        const effective = Math.min(limit ?? MAX_ROWS, MAX_ROWS);
        const rows = await fetchRows(
          userId,
          { invoiceIds: invoiceId ? [invoiceId] : undefined, from, to, search: text },
          effective,
        );
        return {
          transacoes: rows.map((r) => ({
            id: r.id,
            descricao: r.description,
            valorCents: signed(r),
            data: r.date,
            parcela:
              r.installmentNumber && r.installmentTotal
                ? `${r.installmentNumber}/${r.installmentTotal}`
                : null,
            categorias: r.categories.map((c) => c.name),
          })),
        };
      },
    }),

    resumoFatura: tool({
      description:
        "Resumo de uma fatura de cartão (total, pago, situação, vencimento) por mês AAAA-MM-01.",
      inputSchema: z.object({ cardId: z.string().uuid(), mes: z.string() }),
      execute: async ({ cardId, mes }) => {
        const inv = await getInvoiceByMonth(userId, cardId, mes);
        if (!inv) return { encontrada: false };
        return {
          encontrada: true,
          id: inv.id,
          cartao: inv.cardName,
          mesReferencia: inv.referenceMonth,
          fechamento: inv.closingDate,
          vencimento: inv.dueDate,
          situacao: inv.status,
          totalCents: inv.totalCents,
          pagoCents: inv.paidCents,
          quantidadeLancamentos: inv.transactions.length,
        };
      },
    }),

    faturasDoCartao: tool({
      description: "Lista as faturas de um cartão (mais recentes primeiro).",
      inputSchema: z.object({ cardId: z.string().uuid() }),
      execute: async ({ cardId }) => {
        const list = await listInvoicesForCard(userId, cardId);
        return {
          faturas: list.map((f) => ({
            id: f.id,
            mes: f.referenceMonth,
            totalCents: f.totalCents,
            pagoCents: f.paidCents,
            situacao: f.status,
          })),
        };
      },
    }),

    totaisPorCategoria: tool({
      description: "Total por categoria de uma fatura; a soma fecha com o total da fatura.",
      inputSchema: z.object({ invoiceId: z.string().uuid() }),
      execute: async ({ invoiceId }) => {
        const rows = await fetchRows(userId, { invoiceIds: [invoiceId] }, Number.MAX_SAFE_INTEGER);
        const byCat = new Map<string, number>();
        let totalCents = 0;
        for (const r of rows) {
          const sign = r.type === "income" ? -1 : 1;
          totalCents += signed(r);
          if (r.categories.length === 0) {
            byCat.set("Sem categoria", (byCat.get("Sem categoria") ?? 0) + signed(r));
            continue;
          }
          for (const c of r.categories) {
            byCat.set(c.name, (byCat.get(c.name) ?? 0) + sign * c.amountCents);
          }
        }
        return {
          totalCents,
          categorias: [...byCat.entries()].map(([nome, total]) => ({ nome, totalCents: total })),
        };
      },
    }),
    listarCartoes: tool({
      description: "Lista os cartões de crédito ativos do usuário (id e nome).",
      inputSchema: z.object({}),
      execute: async () => {
        const cards = await listFormCardOptions(userId);
        return { cartoes: cards.map((c) => ({ id: c.id, nome: c.name })) };
      },
    }),

    listarContas: tool({
      description: "Lista as contas ativas do usuário (id e nome).",
      inputSchema: z.object({}),
      execute: async () => {
        const accounts = await listFormAccountOptions(userId);
        return { contas: accounts.map((a) => ({ id: a.id, nome: a.name })) };
      },
    }),

    listarCategorias: tool({
      description: "Lista as categorias do usuário (id, nome, tipo e categoria pai).",
      inputSchema: z.object({}),
      execute: async () => {
        const cats = await listFormCategoryOptions(userId);
        return {
          categorias: cats.map((c) => ({
            id: c.id,
            nome: c.name,
            tipo: c.type,
            pai: c.parentName,
          })),
        };
      },
    }),

    listarRecorrencias: tool({
      description:
        "Lista as recorrências do usuário (id, descrição, valor em centavos, tipo, frequência e se está ativa).",
      inputSchema: z.object({}),
      execute: async () => {
        const rows = await listRecurrences(userId);
        return {
          recorrencias: rows.map((r) => ({
            id: r.id,
            descricao: r.description,
            valorCents: r.amountCents,
            tipo: r.type,
            frequencia: r.frequency,
            ativa: r.active,
          })),
        };
      },
    }),

    listarMetas: tool({
      description:
        "Lista as metas do usuário (id, nome, progresso e alvo em centavos, se está vinculada a conta e se está arquivada). Aporte manual só vale para meta sem conta e não arquivada.",
      inputSchema: z.object({}),
      execute: async () => {
        const rows = await listGoals(userId);
        return {
          metas: rows.map((g) => ({
            id: g.id,
            nome: g.name,
            atualCents: g.currentCents,
            alvoCents: g.targetCents,
            vinculadaConta: g.accountId !== null,
            arquivada: g.archived,
          })),
        };
      },
    }),

    orcamentoDoMes: tool({
      description:
        "Orçamento do mês por categoria (orçado e gasto, em centavos). Mês no formato AAAA-MM.",
      inputSchema: z.object({ mes: z.string() }),
      execute: async ({ mes }) => {
        const month = /^\d{4}-\d{2}$/.test(mes) ? `${mes}-01` : mes;
        const settings = await getUserSettings(userId);
        const overview = await loadBudgetsOverview(userId, month, settings.creditCardReportMode);
        return {
          itens: overview.budgets.map((b) => ({
            nome: b.categoryName,
            orcadoCents: b.amountCents,
            gastoCents: b.spentCents,
          })),
          totalOrcadoCents: overview.totalBudgetedCents,
          totalGastoCents: overview.totalSpentCents,
        };
      },
    }),

    totaisPorPeriodo: tool({
      description:
        "Total por categoria num período (de/até AAAA-MM-DD), só despesas e receitas (sem transferências). Despesa positiva, receita negativa.",
      inputSchema: z.object({ from: z.string(), to: z.string() }),
      execute: async ({ from, to }) => {
        const rows: Row[] = [];
        let more = false;
        for (let page = 0; page < PERIOD_MAX_PAGES; page++) {
          const res = await searchTransactions(userId, { from, to }, page);
          rows.push(...res.items);
          more = res.hasMore;
          if (!more || rows.length > PERIOD_MAX_ROWS) break;
        }
        const truncado = rows.length > PERIOD_MAX_ROWS || (rows.length === PERIOD_MAX_ROWS && more);
        const byCat = new Map<string, number>();
        let totalCents = 0;
        for (const r of rows.slice(0, PERIOD_MAX_ROWS)) {
          if (r.type !== "expense" && r.type !== "income") continue;
          const sign = r.type === "income" ? -1 : 1;
          totalCents += signed(r);
          if (r.categories.length === 0) {
            byCat.set("Sem categoria", (byCat.get("Sem categoria") ?? 0) + signed(r));
            continue;
          }
          for (const c of r.categories) {
            byCat.set(c.name, (byCat.get(c.name) ?? 0) + sign * c.amountCents);
          }
        }
        return {
          totalCents,
          categorias: [...byCat.entries()].map(([nome, total]) => ({ nome, totalCents: total })),
          truncado,
        };
      },
    }),
  };
}
