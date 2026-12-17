import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD");

export const statementLineSchema = z.object({
  date: isoDate,
  description: z.string(),
  amountCents: z.number().int(),
  installmentNumber: z.number().int().nullable(),
  installmentTotal: z.number().int().nullable(),
  cardLast4: z.string().nullable(),
  kind: z.enum(["purchase", "international", "fee", "credit"]),
});
export type StatementLine = z.infer<typeof statementLineSchema>;

export const statementExtractionSchema = z.object({
  statementTotalCents: z.number().int(),
  dueDate: isoDate,
  lines: z.array(statementLineSchema),
});
export type StatementExtraction = z.infer<typeof statementExtractionSchema>;

const evidence = { reason: z.string(), evidence: z.string() };

const categorySplit = z.object({
  categoryId: z.string().uuid().nullable(),
  amountCents: z.number().int().positive(),
});

const deleteOperation = z.object({
  id: z.string(),
  type: z.literal("delete"),
  transactionId: z.string().uuid(),
  ...evidence,
});

const updateOperation = z.object({
  id: z.string(),
  type: z.literal("update"),
  transactionId: z.string().uuid(),
  changes: z.object({
    description: z.string().optional(),
    amountCents: z.number().int().positive().optional(),
    date: isoDate.optional(),
    invoiceId: z.string().uuid().optional(),
    isPaid: z.boolean().optional(),
    categories: z.array(categorySplit).optional(),
  }),
  ...evidence,
});

const createOperation = z.object({
  id: z.string(),
  type: z.literal("create"),
  fields: z.object({
    description: z.string(),
    amountCents: z.number().int().positive(),
    kind: z.enum(["expense", "income"]),
    date: isoDate,
    invoiceId: z.string().uuid(),
    categoryId: z.string().uuid().nullable(),
    installmentNumber: z.number().int().positive().optional(),
    installmentTotal: z.number().int().positive().optional(),
  }),
  ...evidence,
});

export const operationSchema = z.discriminatedUnion("type", [
  deleteOperation,
  updateOperation,
  createOperation,
]);
export type Operation = z.infer<typeof operationSchema>;

export type InvoiceRisk = "normal" | "alert";

export type StoredOperation = Operation & {
  risk: InvoiceRisk;
  riskLabel: string | null;
  before: unknown | null;
  effectCents: number;
};

export type ProposalPayload = {
  cardId: string;
  invoiceId: string;
  statementTotalCents: number | null;
  appTotalCents: number;
  operations: StoredOperation[];
  notes: string[];
};
