import { tool, type Tool } from "ai";
import { z } from "zod";
import type { ChatProposalPayload, DomainId } from "./domains/types";
import { getDomain } from "./domains/registry";
import { saveProposal } from "./proposals";
import { buildReadTools } from "./read-tools";
import { accountOperationSchema } from "./domains/account";
import { budgetOperationSchema } from "./domains/budget";
import { goalOperationSchema } from "./domains/goal";
import { recurrenceOperationSchema } from "./domains/recurrence";
import { operationSchema } from "./schemas";

const MAX_OPERATIONS = 30;

export type ProposeResult =
  | { ok: true; proposalId: string; proposal: ChatProposalPayload }
  | { ok: false; message: string };

type ProposeSpec = {
  description: string;
  ctxSchema: z.ZodObject<z.ZodRawShape>;
  opsSchema: z.ZodType;
  title: string;
};

/**
 * Fábrica das ferramentas `propor_*`: só valida e salva uma proposta para o usuário
 * aprovar; nunca escreve nos dados. O `userId` vem da closure, não do modelo.
 */
export function makeProposeTool(userId: string, domain: DomainId, spec: ProposeSpec): Tool {
  return tool({
    description: spec.description,
    inputSchema: spec.ctxSchema.extend({
      operations: z.array(spec.opsSchema).min(1).max(MAX_OPERATIONS),
      notes: z.array(z.string()).optional(),
    }),
    execute: async (input): Promise<ProposeResult> => {
      const raw = input as Record<string, unknown>;
      const ctx = spec.ctxSchema.parse(raw);
      const operations = raw.operations as unknown[];
      const extraNotes = Array.isArray(raw.notes) ? (raw.notes as string[]) : [];

      const built = await getDomain(domain).build(userId, ctx, operations);
      if (built.items.length === 0) {
        return {
          ok: false,
          message: built.notes.join(" ") || "Nenhuma operação válida para propor.",
        };
      }
      const proposal: ChatProposalPayload = {
        kind: "chat",
        title: spec.title,
        items: built.items,
        notes: [...extraNotes, ...built.notes],
        footer: built.footer,
      };
      const saved = await saveProposal(userId, "chat", proposal);
      return { ok: true, proposalId: saved.id, proposal };
    },
  });
}

const PROPOSE_RULES =
  "Esta ferramenta apenas CRIA UMA PROPOSTA para o usuário aprovar; ela não altera nada. " +
  "Use somente ids obtidos pelas ferramentas de leitura. Se faltar informação (descrição, " +
  "categoria), PERGUNTE ao usuário em vez de chutar.";

export function buildChatTools(userId: string): Record<string, Tool> {
  return {
    ...buildReadTools(userId),
    propor_fatura: makeProposeTool(userId, "invoice", {
      description: `Propõe apagar, alterar ou criar lançamentos de UMA fatura de cartão. ${PROPOSE_RULES} Valores em centavos, sempre positivos.`,
      ctxSchema: z.object({ cardId: z.string().uuid(), invoiceId: z.string().uuid() }),
      opsSchema: operationSchema,
      title: "Ajustes na fatura",
    }),
    propor_conta: makeProposeTool(userId, "account", {
      description: `Propõe lançar despesa ou receita em uma CONTA, criar transferência entre contas, ou alterar/apagar lançamento de conta. Lançamento de cartão NÃO vai aqui: use propor_fatura. Transferência só pode ser criada (alterar ou apagar é manual). ${PROPOSE_RULES} Valores em centavos, sempre positivos; datas AAAA-MM-DD; toda despesa/receita precisa de categoria.`,
      ctxSchema: z.object({}),
      opsSchema: accountOperationSchema,
      title: "Ajustes em contas",
    }),
    propor_orcamento: makeProposeTool(userId, "budget", {
      description: `Propõe definir o orçamento de uma categoria de despesa num mês (type "set", month AAAA-MM-01) ou copiar os orçamentos de um mês para outro (type "copy"; o que já existe no destino fica como está). ${PROPOSE_RULES} Valores em centavos, positivos. NUNCA crie categoria: se faltar, peça ao usuário para criar na tela de categorias.`,
      ctxSchema: z.object({}),
      opsSchema: budgetOperationSchema,
      title: "Ajustes em orçamentos",
    }),
    propor_meta: makeProposeTool(userId, "goal", {
      description: `Propõe um aporte manual em uma meta (type "contribute"). Metas vinculadas a conta não aceitam aporte: o progresso vem do saldo. ${PROPOSE_RULES} Valor em centavos, positivo.`,
      ctxSchema: z.object({}),
      opsSchema: goalOperationSchema,
      title: "Aporte em meta",
    }),
    propor_recorrencia: makeProposeTool(userId, "recurrence", {
      description: `Propõe criar uma recorrência (type "create": conta OU cartão, categoria do mesmo tipo, frequência), alterar descrição/valor/data final/dia do mês (type "update") ou pausar/reativar (type "setActive"). Use listarRecorrencias para obter os ids. ${PROPOSE_RULES} Valores em centavos, positivos; datas AAAA-MM-DD.`,
      ctxSchema: z.object({}),
      opsSchema: recurrenceOperationSchema,
      title: "Ajustes em recorrências",
    }),
  };
}
