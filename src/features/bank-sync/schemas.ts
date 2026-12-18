import { z } from "zod";

const uuid = z.string().uuid();
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Data inválida");

export const itemIdSchema = z.string().trim().min(8).max(100);

export const addConnectionSchema = z.object({ itemId: itemIdSchema });

export const saveMappingSchema = z.object({
  connectionId: uuid,
  pluggyAccountId: z.string().trim().min(1).max(100),
  target: z.union([z.literal("ignore"), z.object({ type: z.enum(["account", "card"]), id: uuid })]),
  cutoffDate: isoDate.optional(),
});

export const renewSchema = z.object({ connectionId: uuid, newItemId: itemIdSchema });

export const confirmRenewalSchema = renewSchema.extend({
  choices: z
    .array(
      z.object({
        oldPluggyAccountId: z.string().min(1).max(100),
        newPluggyAccountId: z.string().min(1).max(100),
      }),
    )
    .max(50),
});

export const connectionIdSchema = uuid;
export type SaveMappingInput = z.infer<typeof saveMappingSchema>;
export type RenewInput = z.infer<typeof renewSchema>;
export type ConfirmRenewalInput = z.infer<typeof confirmRenewalSchema>;
