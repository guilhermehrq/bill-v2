// Contexto compartilhado dos resolvers da caixa de entrada. O acesso a dados fica atrás de
// `ResolveStore` (fake em memória nos testes); a implementação com `db` mora em `deps.ts` e só
// é carregada quando nenhum `deps` é injetado.
import type { BankEntryRow } from "@/db/schema";
import type { ActionResult, PayInvoiceInput, TransactionExtra } from "@/features/transactions/core";
import type { InstallmentRowExtra, InstallmentRowInput } from "@/features/ai/installment-row";
import type {
  CreateTransactionInput,
  DeleteScope,
  UpdateTransactionInput,
} from "@/features/transactions/schemas";
import type { SplitInput } from "@/features/transactions/split-amounts";

export type { ActionResult };

export type EntryStatus = BankEntryRow["status"];

export type TxRow = {
  id: string;
  type: "income" | "expense" | "transfer";
  date: string;
  amountCents: number;
  accountId: string | null;
  creditCardId: string | null;
  invoiceId: string | null;
  sourceExternalId: string | null;
  isPaid: boolean;
  installmentNumber: number | null;
  installmentTotal: number | null;
  transferPairId: string | null;
  transferDirection: "in" | "out" | null;
};

export type InvoiceInfo = {
  id: string;
  cardId: string;
  referenceMonth: string; // YYYY-MM-01
  totalCents: number;
  paidCents: number;
  closingDay: number;
};

export type CategoryInfo = { id: string; type: "income" | "expense" };

export type CardInfo = { closingDay: number; dueDay: number };

export interface ResolveStore {
  /** Troca atômica do status para `resolving`; `null` se outra chamada ganhou. */
  claimEntry(userId: string, entryId: string, from: EntryStatus): Promise<BankEntryRow | null>;
  /** Devolve a entrada ao status dado (erro no meio da resolução). */
  releaseEntry(userId: string, entryId: string, to: EntryStatus): Promise<void>;
  getEntry(userId: string, entryId: string): Promise<BankEntryRow | null>;
  updateEntry(userId: string, entryId: string, patch: Partial<BankEntryRow>): Promise<void>;
  /** Corte do mapeamento da entrada; `null` se ela não tem mapeamento. */
  getCutoff(userId: string, entry: BankEntryRow): Promise<string | null>;
  /** Import da última sincronização da conexão (vai em `transactions.import_id`). */
  getImportId(userId: string, connectionId: string): Promise<string | null>;
  getTransaction(userId: string, transactionId: string): Promise<TxRow | null>;
  countSplits(userId: string, transactionId: string): Promise<number>;
  getCard(userId: string, cardId: string): Promise<CardInfo | null>;
  getInvoiceById(userId: string, invoiceId: string): Promise<InvoiceInfo | null>;
  findInvoice(userId: string, cardId: string, referenceMonth: string): Promise<InvoiceInfo | null>;
  /** Faturas do cartão ainda não quitadas, da mais antiga para a mais nova. */
  listOpenInvoices(userId: string, cardId: string): Promise<InvoiceInfo[]>;
  /** `null` se a conta não é do usuário. */
  getAccount(userId: string, accountId: string): Promise<{ id: string } | null>;
  /** Pagamento de fatura lançado à mão (tag `pagamento-fatura`, sem origem bancária) que casa com a entrada. */
  findManualInvoicePayment(userId: string, entry: BankEntryRow): Promise<string | null>;
  /** Só devolve as categorias que pertencem ao usuário. */
  getCategories(userId: string, ids: string[]): Promise<CategoryInfo[]>;
}

export interface ResolveDeps {
  store: ResolveStore;
  updateTransaction(
    userId: string,
    id: string,
    input: UpdateTransactionInput,
    extra?: Pick<TransactionExtra, "sourceExternalId" | "importId">,
  ): Promise<ActionResult>;
  deleteTransaction(userId: string, id: string, scope?: DeleteScope): Promise<ActionResult>;
  createTransaction(
    userId: string,
    input: CreateTransactionInput,
    extra?: TransactionExtra,
  ): Promise<ActionResult<{ id: string; ids: string[] }>>;
  payInvoice(
    userId: string,
    input: PayInvoiceInput,
    extra?: Pick<TransactionExtra, "sourceExternalId" | "importId">,
  ): Promise<ActionResult<{ ids: string[]; invoiceCardId: string }>>;
  createInstallments(
    userId: string,
    params: {
      creditCardId: string;
      invoiceId: string | null;
      categories: SplitInput[];
      description: string;
      amountCents: number;
      date: string;
      notes: string | null;
      tags: string[];
      installmentTotal: number;
    },
    firstExtra?: { sourceExternalId?: string; importId?: string },
  ): Promise<{ ids: string[] }>;
  insertInstallmentRow(
    userId: string,
    row: InstallmentRowInput,
    extra?: InstallmentRowExtra,
  ): Promise<string>;
  /** O trigger só roda no INSERT: a data de compra do banco entra por UPDATE. */
  setPurchaseDate(userId: string, transactionId: string, purchaseDate: string): Promise<void>;
  ensureInvoice(
    userId: string,
    cardId: string,
    referenceMonth: string,
    closingDay: number,
    dueDay: number,
  ): Promise<string>;
}

// Import dinâmico: os testes injetam `deps` e nunca carregam `@/db`.
export async function resolveDeps(deps?: ResolveDeps): Promise<ResolveDeps> {
  if (deps) return deps;
  return (await import("./deps")).createResolveDeps();
}

export const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

export async function claimEntry(
  userId: string,
  entryId: string,
  from: "pending" | "changed" | "missing",
  deps?: ResolveDeps,
): Promise<BankEntryRow | null> {
  return (await resolveDeps(deps)).store.claimEntry(userId, entryId, from);
}

export async function releaseEntry(
  userId: string,
  entryId: string,
  to: EntryStatus,
  deps?: ResolveDeps,
): Promise<void> {
  await (await resolveDeps(deps)).store.releaseEntry(userId, entryId, to);
}

export const CLAIM_LOST = "Esta entrada já foi resolvida ou está sendo resolvida.";
