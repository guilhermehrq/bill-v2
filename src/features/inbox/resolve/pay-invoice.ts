// Pagamento de fatura pela caixa: a saída da conta paga a fatura (inclusive parcial) e o
// crédito correspondente no cartão é resolvido junto, pelo `pair_entry_id`.
import type { BankEntryRow } from "@/db/schema";
import { CLAIM_LOST, fail, resolveDeps, type ActionResult, type ResolveDeps } from "./context";
import { brl } from "./plan";

export async function resolvePayInvoice(
  userId: string,
  entryId: string,
  // `confirmedRisk` existe por simetria: pagar fatura só acrescenta pagamento (o núcleo recusa
  // fatura quitada e valor acima do saldo), então não há alteração de fatura a confirmar.
  p: { invoiceId: string; amountCents?: number; confirmedRisk: boolean },
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "pending");
  if (!entry) return fail(CLAIM_LOST);

  // O crédito do cartão é opcional: se já foi resolvido por outro caminho, só o pagamento vale.
  const credit = entry.pairEntryId
    ? await d.store.claimEntry(userId, entry.pairEntryId, "pending")
    : null;
  const back = async () => {
    await d.store.releaseEntry(userId, entry.id, "pending");
    if (credit) await d.store.releaseEntry(userId, credit.id, "pending");
  };

  try {
    const res = await doPay(d, userId, entry, credit, p);
    if (!res.ok) await back();
    return res;
  } catch (e) {
    // Se o pagamento chegou a ser gravado, o índice único de `source_external_id` impede que
    // um novo clique o duplique.
    await back();
    return fail(e instanceof Error ? e.message : "Falha ao registrar o pagamento");
  }
}

async function doPay(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  credit: BankEntryRow | null,
  p: { invoiceId: string; amountCents?: number },
): Promise<ActionResult> {
  if (!entry.accountId || entry.creditCardId || entry.direction !== "out") {
    return fail("Só uma saída de conta paga fatura.");
  }
  const cutoff = await d.store.getCutoff(userId, entry);
  if (!cutoff) return fail("A conta desta entrada não tem data de corte configurada.");
  if (entry.effectiveDate < cutoff) return fail("Esta entrada é anterior à data de corte.");

  const invoice = await d.store.getInvoiceById(userId, p.invoiceId);
  if (!invoice) return fail("Fatura não encontrada.");

  const amount = p.amountCents ?? entry.amountCents;
  if (amount <= 0) return fail("O valor precisa ser maior que zero.");
  const outstanding = invoice.totalCents - invoice.paidCents;
  if (outstanding <= 0) return fail("Esta fatura já está paga.");
  if (amount > outstanding) {
    return fail(
      `O valor ${brl(amount)} é maior que o saldo em aberto da fatura (${brl(outstanding)}).`,
    );
  }

  if (await d.store.findManualInvoicePayment(userId, entry)) {
    return fail(
      "Já existe pagamento lançado à mão para esta fatura: vincule a entrada a ele em vez de registrar de novo.",
    );
  }

  const importId = await d.store.getImportId(userId, entry.connectionId);
  const r = await d.payInvoice(
    userId,
    {
      invoiceId: invoice.id,
      accountId: entry.accountId,
      amountCents: amount,
      date: entry.effectiveDate,
    },
    { sourceExternalId: entry.externalId, ...(importId ? { importId } : {}) },
  );
  if (!r.ok) return fail(r.error);

  const paymentId = r.data.ids[0] ?? null;
  await d.store.updateEntry(userId, entry.id, {
    status: "created",
    resolvedTransactionId: paymentId,
    resolvedAt: new Date(),
    resolution: { kind: "payInvoice", invoiceId: invoice.id, amountCents: amount },
  });
  if (credit) {
    await d.store.updateEntry(userId, credit.id, {
      status: "ignored",
      resolvedAt: new Date(),
      resolution: { kind: "ignore", reason: "pagamento recebido", pair: entry.id },
    });
  }
  return { ok: true, data: undefined };
}

// Resolve só o crédito do cartão (o pagamento já foi tratado do outro lado).
export async function resolvePairOnly(
  userId: string,
  entryId: string,
  deps?: ResolveDeps,
): Promise<ActionResult> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "pending");
  if (!entry) return fail(CLAIM_LOST);
  if (!entry.creditCardId || entry.direction !== "in") {
    await d.store.releaseEntry(userId, entryId, "pending");
    return fail("Só o crédito de pagamento no cartão se resolve por aqui.");
  }
  try {
    await d.store.updateEntry(userId, entryId, {
      status: "ignored",
      resolvedAt: new Date(),
      resolution: { kind: "pair", pair: entry.pairEntryId, reason: "pagamento recebido" },
    });
    return { ok: true, data: undefined };
  } catch (e) {
    await d.store.releaseEntry(userId, entryId, "pending");
    return fail(e instanceof Error ? e.message : "Falha ao resolver o crédito");
  }
}
