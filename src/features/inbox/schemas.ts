import { z } from "zod";

// Nada de `userId` aqui: a identidade vem sempre da sessão.
const id = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const split = z.object({
  categoryId: id.nullable(),
  amountCents: z.number().int().positive(),
});

export const entryIdSchema = z.object({ entryId: id });

export const linkSchema = z.object({
  entryId: id,
  transactionId: id,
  acceptDiff: z.boolean().default(false),
  confirmedRisk: z.boolean().default(false),
  splits: z.array(split).min(1).optional(),
});

export const previewLinkSchema = z.object({ entryId: id, transactionId: id });

export const createSchema = z.object({
  entryId: id,
  name: z.string().trim().min(1).max(200),
  categories: z.array(split).min(1),
  date: isoDate.optional(),
  amountCents: z.number().int().positive().optional(),
  invoiceId: id.nullable().optional(),
  moveToNextOpenInvoice: z.boolean().optional(),
  confirmedRisk: z.boolean().default(false),
  tags: z.array(z.string().trim().min(1)).optional(),
  notes: z.string().trim().max(2000).optional(),
  installments: z.enum(["this", "all", "thisAndRest"]).optional(),
});

export const transferSchema = z.object({
  entryId: id,
  destinationAccountId: id.optional(),
  confirmedRisk: z.boolean().optional(),
});

export const payInvoiceEntrySchema = z.object({
  entryId: id,
  invoiceId: id,
  amountCents: z.number().int().positive().optional(),
  confirmedRisk: z.boolean().default(false),
});

export const ignoreSchema = z.object({ entryId: id, pairToo: z.boolean().optional() });

export const applyChangeSchema = z.object({
  entryId: id,
  confirmedRisk: z.boolean().default(false),
});

export const confirmBatchSchema = z.object({
  entryIds: z.array(id).min(1).max(500),
  expected: z.object({
    count: z.number().int().min(0),
    totalCents: z.number().int().min(0),
  }),
});

const matchType = z.enum(["exact", "contains"]);
const scope = z.string().min(1).max(64);

export const saveRuleSchema = z.object({
  matchKey: z.string().min(1).max(200),
  matchType: matchType.default("exact"),
  displayName: z.string().trim().min(1).max(200),
  categoryId: id.nullable().default(null),
  appliesTo: scope.default("any"),
});

export const updateRuleSchema = z.object({
  id,
  matchKey: z.string().min(1).max(200).optional(),
  matchType: matchType.optional(),
  displayName: z.string().trim().min(1).max(200).optional(),
  categoryId: id.nullable().optional(),
  appliesTo: scope.optional(),
});

export const ruleIdSchema = z.object({ id });
