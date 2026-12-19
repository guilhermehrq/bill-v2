"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePluggyUser } from "@/features/bank-sync/actions";
import { analyzeEntries } from "./analyze";
import { confirmBatch, previewBatch, type BatchPreview } from "./batch";
import { createFromEntry, type CreateResult } from "./resolve/create";
import { linkEntry, previewLink, type LinkPreview } from "./resolve/link";
import { resolvePayInvoice } from "./resolve/pay-invoice";
import {
  applyChange,
  confirmMissingDelete,
  ignoreEntry,
  keepAsIs,
  keepMissing,
} from "./resolve/simple";
import { resolveTransfer } from "./resolve/transfer";
import {
  applyChangeSchema,
  confirmBatchSchema,
  createSchema,
  entryIdSchema,
  ignoreSchema,
  linkSchema,
  payInvoiceEntrySchema,
  previewLinkSchema,
  transferSchema,
} from "./schemas";

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

function revalidateAll() {
  revalidatePath("/importar");
  revalidatePath("/extrato");
  revalidatePath("/cartoes");
}

// Sessão e `isPluggyUser` primeiro; só então o corpo é validado. O `userId` nunca vem do cliente.
async function guarded<S extends z.ZodTypeAny, T>(
  schema: S,
  input: unknown,
  fn: (userId: string, data: z.infer<S>) => Promise<Result<T>>,
  opts: { revalidate?: boolean } = { revalidate: true },
): Promise<Result<T>> {
  const auth = await requirePluggyUser();
  if (!auth.ok) return auth;
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos" };
  try {
    const r = await fn(auth.userId, parsed.data);
    if (r.ok && opts.revalidate) revalidateAll();
    return r;
  } catch {
    return { ok: false, error: "Não foi possível concluir a ação" };
  }
}

export async function linkAction(input: unknown): Promise<Result<{ transactionId: string }>> {
  return guarded(linkSchema, input, (userId, p) => linkEntry(userId, p.entryId, p));
}

export async function previewLinkAction(input: unknown): Promise<Result<LinkPreview>> {
  return guarded(
    previewLinkSchema,
    input,
    async (userId, p) => ({
      ok: true,
      data: await previewLink(userId, p.entryId, p.transactionId),
    }),
    { revalidate: false },
  );
}

export async function createAction(input: unknown): Promise<Result<CreateResult>> {
  return guarded(createSchema, input, (userId, { entryId, ...p }) =>
    createFromEntry(userId, entryId, p),
  );
}

export async function transferAction(
  input: unknown,
): Promise<Result<{ transactionIds: string[] }>> {
  return guarded(transferSchema, input, (userId, { entryId, ...p }) =>
    resolveTransfer(userId, entryId, p),
  );
}

// Nome diferente de `payInvoiceAction` (cartões), que paga a partir da tela da fatura.
export async function payInvoiceEntryAction(input: unknown): Promise<Result> {
  return guarded(payInvoiceEntrySchema, input, (userId, { entryId, ...p }) =>
    resolvePayInvoice(userId, entryId, p),
  );
}

export async function ignoreAction(input: unknown): Promise<Result> {
  return guarded(ignoreSchema, input, (userId, p) =>
    ignoreEntry(userId, p.entryId, { pairToo: p.pairToo }),
  );
}

export async function applyChangeAction(input: unknown): Promise<Result> {
  return guarded(applyChangeSchema, input, (userId, p) =>
    applyChange(userId, p.entryId, { confirmedRisk: p.confirmedRisk }),
  );
}

export async function keepAsIsAction(input: unknown): Promise<Result> {
  return guarded(entryIdSchema, input, (userId, p) => keepAsIs(userId, p.entryId));
}

export async function confirmMissingDeleteAction(input: unknown): Promise<Result> {
  return guarded(entryIdSchema, input, (userId, p) => confirmMissingDelete(userId, p.entryId));
}

export async function keepMissingAction(input: unknown): Promise<Result> {
  return guarded(entryIdSchema, input, (userId, p) => keepMissing(userId, p.entryId));
}

// Refaz a análise de uma entrada pendente (a sugestão gravada é só uma dica).
export async function reanalyzeAction(input: unknown): Promise<Result> {
  return guarded(entryIdSchema, input, async (userId, p) => {
    await analyzeEntries(userId, [p.entryId]);
    return { ok: true, data: undefined };
  });
}

export async function previewBatchAction(): Promise<Result<BatchPreview>> {
  return guarded(
    z.undefined(), // sem corpo: o conjunto vem sempre do servidor
    undefined,
    async (userId) => ({ ok: true, data: await previewBatch(userId) }),
    { revalidate: false },
  );
}

export async function confirmBatchAction(
  input: unknown,
): Promise<Result<{ applied: number; skipped: { entryId: string; reason: string }[] }>> {
  return guarded(confirmBatchSchema, input, (userId, p) => confirmBatch(userId, p));
}
