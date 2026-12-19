// Transferência entre contas próprias: uma transferência no Bill resolve as duas entradas do par.
import type { BankEntryRow } from "@/db/schema";
import { CLAIM_LOST, fail, resolveDeps, type ActionResult, type ResolveDeps } from "./context";

const DESCRIPTION = "Transferência entre contas";

export async function resolveTransfer(
  userId: string,
  entryId: string,
  // `confirmedRisk` existe por simetria com as demais resoluções: transferência entre contas
  // não mexe em fatura, então não há risco a confirmar.
  p: { destinationAccountId?: string; confirmedRisk?: boolean } = {},
  deps?: ResolveDeps,
): Promise<ActionResult<{ transactionIds: string[] }>> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "pending");
  if (!entry) return fail(CLAIM_LOST);

  let pair: BankEntryRow | null = null;
  if (entry.pairEntryId) {
    pair = await d.store.claimEntry(userId, entry.pairEntryId, "pending");
    if (!pair) {
      await d.store.releaseEntry(userId, entry.id, "pending");
      return fail("O outro lado desta transferência já foi resolvido.");
    }
  }

  const created: string[] = [];
  try {
    const res = await doTransfer(d, userId, entry, pair, p, created);
    if (!res.ok) await release(d, userId, entry, pair);
    return res;
  } catch (e) {
    if (created[0]) {
      try {
        await d.deleteTransaction(userId, created[0], "only");
      } catch {
        // melhor esforço
      }
    }
    await release(d, userId, entry, pair);
    return fail(e instanceof Error ? e.message : "Falha ao registrar a transferência");
  }
}

async function release(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  pair: BankEntryRow | null,
) {
  await d.store.releaseEntry(userId, entry.id, "pending");
  if (pair) await d.store.releaseEntry(userId, pair.id, "pending");
}

async function afterCutoff(d: ResolveDeps, userId: string, e: BankEntryRow): Promise<boolean> {
  const cutoff = await d.store.getCutoff(userId, e);
  return Boolean(cutoff) && e.effectiveDate >= cutoff!;
}

async function doTransfer(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  pair: BankEntryRow | null,
  p: { destinationAccountId?: string },
  created: string[],
): Promise<ActionResult<{ transactionIds: string[] }>> {
  if (!entry.accountId) return fail("Transferência só vale para entradas de conta.");
  if (!(await afterCutoff(d, userId, entry)))
    return fail("Esta entrada é anterior à data de corte.");

  let sourceAccountId: string;
  let destinationAccountId: string;
  let date = entry.effectiveDate;
  let outEntry: BankEntryRow | null = null;
  let inEntry: BankEntryRow | null = null;
  const importId = await d.store.getImportId(userId, entry.connectionId);
  const extra: { sourceExternalId?: string; pairSourceExternalId?: string; importId?: string } = {};

  if (pair) {
    if (!pair.accountId) return fail("O outro lado da transferência não é de uma conta.");
    if (pair.accountId === entry.accountId) return fail("As duas entradas são da mesma conta.");
    if (pair.direction === entry.direction)
      return fail("As entradas precisam ter sentidos opostos.");
    if (pair.amountCents !== entry.amountCents)
      return fail("As duas entradas têm valores diferentes.");
    if (!(await afterCutoff(d, userId, pair)))
      return fail("O outro lado é anterior à data de corte.");
    outEntry = entry.direction === "out" ? entry : pair;
    inEntry = entry.direction === "out" ? pair : entry;
    sourceAccountId = outEntry.accountId!;
    destinationAccountId = inEntry.accountId!;
    date = outEntry.effectiveDate;
    extra.sourceExternalId = outEntry.externalId;
    extra.pairSourceExternalId = inEntry.externalId;
  } else {
    if (!p.destinationAccountId) return fail("Escolha a outra conta da transferência.");
    if (p.destinationAccountId === entry.accountId) return fail("Escolha uma conta diferente.");
    const other = await d.store.getAccount(userId, p.destinationAccountId);
    if (!other) return fail("Conta não encontrada.");
    if (entry.direction === "out") {
      outEntry = entry;
      sourceAccountId = entry.accountId;
      destinationAccountId = other.id;
      extra.sourceExternalId = entry.externalId;
    } else {
      inEntry = entry;
      sourceAccountId = other.id;
      destinationAccountId = entry.accountId;
      extra.pairSourceExternalId = entry.externalId;
    }
  }
  if (importId) extra.importId = importId;

  const r = await d.createTransaction(
    userId,
    {
      type: "transfer",
      sourceAccountId,
      destinationAccountId,
      amountCents: entry.amountCents,
      description: DESCRIPTION,
      date,
      tags: [],
    },
    extra,
  );
  if (!r.ok) return fail(r.error);
  created.push(...r.data.ids);
  const [outId, inId] = r.data.ids;

  const mark = (e: BankEntryRow, txId: string | undefined) =>
    d.store.updateEntry(userId, e.id, {
      status: "created",
      resolvedTransactionId: txId ?? null,
      resolvedAt: new Date(),
      resolution: { kind: "transfer", transactionIds: r.data.ids, pair: pair ? true : false },
    });
  if (outEntry) await mark(outEntry, outId);
  if (inEntry) await mark(inEntry, inId);
  return { ok: true, data: { transactionIds: r.data.ids } };
}
