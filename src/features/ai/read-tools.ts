import { tool, type Tool } from "ai";
import { z } from "zod";
import { getInvoiceByMonth, listInvoicesForCard } from "@/features/cards/invoice-queries";
import { searchTransactions } from "@/features/transactions/list-queries";

const MAX_ROWS = 100;
const MAX_PAGES = 20;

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
  };
}
