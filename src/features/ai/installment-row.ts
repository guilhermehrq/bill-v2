import { db } from "@/db";
import { transactions } from "@/db/schema";
import { insertSplits, primaryCategoryId } from "@/features/transactions/category-splits";
import type { SplitInput } from "@/features/transactions/split-amounts";

export type InstallmentRowInput = {
  creditCardId: string;
  invoiceId: string;
  description: string;
  amountCents: number;
  date: string;
  purchaseDate: string;
  categories: SplitInput[];
  installmentNumber: number;
  installmentTotal: number;
  installmentOfId: string | null;
  type: "expense" | "income";
};

export function validateInstallmentRowInput(
  p: Pick<
    InstallmentRowInput,
    "amountCents" | "categories" | "installmentNumber" | "installmentTotal"
  >,
): void {
  if (p.installmentNumber < 1 || p.installmentNumber > p.installmentTotal) {
    throw new Error("Parcela fora do intervalo 1..total");
  }
  if (p.amountCents <= 0) throw new Error("Valor deve ser maior que zero");
  const sum = p.categories.reduce((acc, c) => acc + c.amountCents, 0);
  if (sum !== p.amountCents) throw new Error("A soma das categorias difere do valor");
}

/** Insere uma única parcela com fatura explícita (série começa na parcela 1 nas ações existentes). */
/** Campos extras (origem bancária, tags, notas); só a caixa de entrada os usa. */
export type InstallmentRowExtra = {
  sourceExternalId?: string;
  importId?: string;
  tags?: string[];
  notes?: string | null;
};

export async function insertInstallmentRow(
  userId: string,
  p: InstallmentRowInput,
  extra: InstallmentRowExtra = {},
): Promise<string> {
  validateInstallmentRowInput(p);
  return await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(transactions)
      .values({
        userId,
        type: p.type,
        description: p.description,
        amountCents: p.amountCents,
        date: p.date,
        purchaseDate: p.purchaseDate,
        creditCardId: p.creditCardId,
        invoiceId: p.invoiceId,
        categoryId: primaryCategoryId(p.categories),
        isPaid: true,
        installmentOfId: p.installmentOfId,
        installmentNumber: p.installmentNumber,
        installmentTotal: p.installmentTotal,
        ...(extra.sourceExternalId ? { sourceExternalId: extra.sourceExternalId } : {}),
        ...(extra.importId ? { importId: extra.importId } : {}),
        ...(extra.tags ? { tags: extra.tags } : {}),
        ...(extra.notes ? { notes: extra.notes } : {}),
      })
      .returning({ id: transactions.id });
    if (!row) throw new Error("Falha ao inserir parcela");
    await insertSplits(tx, userId, row.id, p.categories);
    return row.id;
  });
}
