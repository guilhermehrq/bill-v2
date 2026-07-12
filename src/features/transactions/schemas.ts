import { z } from "zod";

const baseFields = {
  description: z.string().trim().min(1, "Informe a descrição"),
  amountCents: z.number().int().positive("Valor precisa ser maior que zero"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
  notes: z.string().trim().optional().or(z.literal("")),
  tags: z.array(z.string().trim().min(1)).default([]),
};

const splitItem = z.object({
  categoryId: z.string().uuid().nullable(),
  amountCents: z.number().int().positive(),
});

function validateCategories(d: { amountCents: number; categories: z.infer<typeof splitItem>[] }) {
  const sum = d.categories.reduce((s, c) => s + c.amountCents, 0);
  if (sum !== d.amountCents) return false;
  const ids = d.categories.map((c) => c.categoryId);
  if (new Set(ids).size !== ids.length) return false; // sem duplicados (inclui 2x null)
  if (d.categories.length > 1 && ids.some((id) => id === null)) return false; // split exige categoria
  return true;
}

export const createIncomeOrExpenseSchema = z
  .object({
    type: z.enum(["income", "expense"]),
    accountId: z.string().uuid().nullable().optional(),
    creditCardId: z.string().uuid().nullable().optional(),
    categories: z.array(splitItem).min(1, "Informe ao menos uma categoria"),
    invoiceId: z.string().uuid().nullable().optional(),
    isPaid: z.boolean().default(true),
    installmentTotal: z.number().int().min(1).max(24).optional(),
    ...baseFields,
  })
  .refine((d) => Boolean(d.accountId) !== Boolean(d.creditCardId), {
    message: "Escolha uma conta ou um cartão (não os dois)",
    path: ["accountId"],
  })
  .refine(
    (d) =>
      !d.installmentTotal ||
      d.installmentTotal === 1 ||
      (d.type === "expense" && Boolean(d.creditCardId)),
    {
      message: "Parcelamento só vale para despesas no cartão",
      path: ["installmentTotal"],
    },
  )
  .refine(validateCategories, {
    message: "A soma das categorias precisa ser igual ao valor total, sem repetir categoria",
    path: ["categories"],
  });
export type CreateIncomeOrExpenseInput = z.infer<typeof createIncomeOrExpenseSchema>;

export const createTransferSchema = z
  .object({
    type: z.literal("transfer"),
    sourceAccountId: z.string().uuid(),
    destinationAccountId: z.string().uuid(),
    ...baseFields,
  })
  .refine((d) => d.sourceAccountId !== d.destinationAccountId, {
    message: "Origem e destino precisam ser diferentes",
    path: ["destinationAccountId"],
  });
export type CreateTransferInput = z.infer<typeof createTransferSchema>;

export type CreateTransactionInput = CreateIncomeOrExpenseInput | CreateTransferInput;

// Escopo de uma edição que atinge um grupo (parcelamento ou recorrência):
// "only" = só esta; "future" = esta e as próximas; "all" = todas.
export const updateScopeSchema = z.enum(["only", "future", "all"]);
export type UpdateScope = z.infer<typeof updateScopeSchema>;

export const updateTransactionSchema = z.object({
  description: z.string().trim().min(1).optional(),
  amountCents: z.number().int().positive().optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  accountId: z.string().uuid().nullable().optional(),
  creditCardId: z.string().uuid().nullable().optional(),
  invoiceId: z.string().uuid().nullable().optional(),
  categories: z.array(splitItem).min(1).optional(),
  isPaid: z.boolean().optional(),
  notes: z.string().trim().nullable().optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  scope: updateScopeSchema.optional(),
});
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>;

// Escopo de exclusão. Parcelas usam "all" (remove o parcelamento inteiro).
// Recorrências usam "only" | "previous" | "future" | "all".
export const deleteScopeSchema = z.enum(["only", "all", "previous", "future"]);
export type DeleteScope = z.infer<typeof deleteScopeSchema>;

export const allocationItem = z.object({
  expenseTransactionId: z.string().uuid(),
  categoryId: z.string().uuid().nullable(),
  amountCents: z.number().int().positive(),
});
export type AllocationItem = z.infer<typeof allocationItem>;

export const reimbursementAllocationsInputSchema = z.object({
  reimbursementTransactionId: z.string().uuid(),
  allocations: z.array(allocationItem).default([]),
});
export type ReimbursementAllocationsInput = z.infer<typeof reimbursementAllocationsInputSchema>;

export const expenseLinkItem = z.object({
  reimbursementTransactionId: z.string().uuid(),
  categoryId: z.string().uuid().nullable(),
  amountCents: z.number().int().positive(),
});

// Editing reimbursement links from the expense side: one expense, many reimbursements.
export const expenseReimbursementsInputSchema = z.object({
  expenseTransactionId: z.string().uuid(),
  links: z.array(expenseLinkItem).default([]),
});
export type ExpenseReimbursementsInput = z.infer<typeof expenseReimbursementsInputSchema>;
