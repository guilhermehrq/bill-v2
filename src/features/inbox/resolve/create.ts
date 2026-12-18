// Criação de lançamento (ou compra parcelada) a partir de uma entrada do banco (spec §4/§5).
import type { BankEntryRow } from "@/db/schema";
import { bankReferenceMonth } from "@/features/ai/bank-invoice";
import type { SplitInput } from "@/features/transactions/split-amounts";
import {
  CLAIM_LOST,
  fail,
  resolveDeps,
  type ActionResult,
  type InvoiceInfo,
  type ResolveDeps,
} from "./context";
import type { Suggestion } from "../analyze";
import { shouldOfferRule } from "../rules";
import { brl, describeRisk } from "./plan";

export type CreateParams = {
  name: string;
  categories: SplitInput[];
  date?: string;
  amountCents?: number;
  invoiceId?: string | null;
  moveToNextOpenInvoice?: boolean;
  confirmedRisk: boolean;
  tags?: string[];
  notes?: string;
  installments?: "this" | "all" | "thisAndRest";
};

const pad = (n: number) => String(n).padStart(2, "0");

// Soma meses a uma data ISO, mantendo o dia (ou o último dia do mês, se não existir).
function addMonthsDate(iso: string, months: number): string {
  const [y = 0, m = 1, d = 1] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

export const addMonthsRef = (ref: string, months: number) =>
  `${addMonthsDate(ref, months).slice(0, 8)}01`;

// O que a triagem aprendeu com esta criação; `changed` = o usuário mudou o nome ou a categoria
// sugeridos (a UI então oferece "aplicar sempre que vier <merchantKey>?").
export type Learned = {
  merchantKey: string;
  name: string;
  categoryId: string | null;
  changed: boolean;
};

export type CreateResult = { transactionIds: string[]; learned: Learned };

export async function createFromEntry(
  userId: string,
  entryId: string,
  p: CreateParams,
  deps?: ResolveDeps,
): Promise<ActionResult<CreateResult>> {
  const d = await resolveDeps(deps);
  const entry = await d.store.claimEntry(userId, entryId, "pending");
  if (!entry) return fail(CLAIM_LOST);

  const created: string[] = [];
  const undo = async () => {
    if (created.length === 0) return;
    try {
      await d.deleteTransaction(userId, created[0]!, created.length > 1 ? "all" : "only");
    } catch {
      // melhor esforço: o erro original é o que importa ao usuário
    }
  };

  try {
    const res = await doCreate(d, userId, entry, p, created);
    if (!res.ok) {
      await undo();
      await d.store.releaseEntry(userId, entryId, "pending");
      return res;
    }
    const suggestion = entry.suggestion as Suggestion | null;
    const name = p.name.trim();
    const categoryId = p.categories[0]?.categoryId ?? null;
    return {
      ok: true as const,
      data: {
        transactionIds: res.data.transactionIds,
        learned: {
          merchantKey: entry.merchantKey,
          name,
          categoryId,
          changed: shouldOfferRule(
            suggestion ? { name: suggestion.name, categoryId: suggestion.categoryId } : null,
            { name, categoryId },
          ),
        },
      },
    };
  } catch (e) {
    await undo();
    await d.store.releaseEntry(userId, entryId, "pending");
    return fail(e instanceof Error ? e.message : "Falha ao criar o lançamento");
  }
}

async function validateCategories(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  categories: SplitInput[],
  amount: number,
) {
  if (categories.length === 0) return fail("Informe ao menos uma categoria.");
  if (categories.reduce((s, c) => s + c.amountCents, 0) !== amount) {
    return fail(`As divisões precisam somar ${brl(amount)}.`);
  }
  const ids = categories.map((c) => c.categoryId);
  if (new Set(ids).size !== ids.length) return fail("Não repita categoria nas divisões.");
  if (categories.length > 1 && ids.some((id) => id === null)) {
    return fail("Cada divisão precisa de uma categoria.");
  }
  const wanted = ids.filter((id): id is string => id !== null);
  const found = await d.store.getCategories(userId, wanted);
  const type = entry.direction === "out" ? "expense" : "income";
  for (const id of wanted) {
    const c = found.find((x) => x.id === id);
    if (!c) return fail("Categoria não encontrada.");
    if (c.type !== type) {
      return fail(
        type === "expense"
          ? "Use categorias de despesa para uma saída."
          : "Use categorias de receita para uma entrada.",
      );
    }
  }
  return { ok: true as const };
}

async function doCreate(
  d: ResolveDeps,
  userId: string,
  entry: BankEntryRow,
  p: CreateParams,
  created: string[],
): Promise<ActionResult<{ transactionIds: string[] }>> {
  const name = p.name.trim();
  if (!name) return fail("Informe o nome do lançamento.");

  const cutoff = await d.store.getCutoff(userId, entry);
  if (!cutoff) return fail("A conta desta entrada não tem data de corte configurada.");
  const amount = p.amountCents ?? entry.amountCents;
  const date = p.date ?? entry.effectiveDate;
  if (entry.effectiveDate < cutoff || date < cutoff) {
    return fail("Esta entrada é anterior à data de corte.");
  }
  if (amount <= 0) return fail("O valor precisa ser maior que zero.");

  const cv = await validateCategories(d, userId, entry, p.categories, amount);
  if (!cv.ok) return cv;

  const type = entry.direction === "out" ? "expense" : "income";
  const importId = await d.store.getImportId(userId, entry.connectionId);
  const origin = { sourceExternalId: entry.externalId, ...(importId ? { importId } : {}) };
  const tags = p.tags ?? [];

  const finish = async (ids: string[], installments: string | null) => {
    await d.store.updateEntry(userId, entry.id, {
      status: "created",
      resolvedTransactionId: ids[0] ?? null,
      resolvedAt: new Date(),
      resolution: { kind: "create", transactionIds: ids, installments },
    });
    return { ok: true as const, data: { transactionIds: ids } };
  };

  // ---- conta ----
  if (!entry.creditCardId) {
    const r = await d.createTransaction(
      userId,
      {
        type,
        accountId: entry.accountId,
        creditCardId: null,
        categories: p.categories,
        isPaid: true,
        description: name,
        amountCents: amount,
        date,
        notes: p.notes ?? "",
        tags,
      },
      origin,
    );
    if (!r.ok) return fail(r.error);
    created.push(...r.data.ids);
    return finish(r.data.ids, null);
  }

  // ---- cartão: a fatura vai sempre explícita, nunca pelo trigger ----
  const cardId = entry.creditCardId;
  const card = await d.store.getCard(userId, cardId);
  if (!card) return fail("Cartão não encontrado.");

  const defaultRef = bankReferenceMonth(date, card.closingDay);
  let ref = defaultRef;
  let first: InvoiceInfo | null;
  if (p.invoiceId) {
    first = await d.store.getInvoiceById(userId, p.invoiceId);
    if (!first || first.cardId !== cardId) return fail("A fatura escolhida não é deste cartão.");
    ref = first.referenceMonth;
  } else if (p.moveToNextOpenInvoice) {
    const open = await d.store.listOpenInvoices(userId, cardId);
    first = open.find((i) => i.referenceMonth > defaultRef) ?? null;
    ref = first ? first.referenceMonth : addMonthsRef(defaultRef, 1);
    if (!first) first = await d.store.findInvoice(userId, cardId, ref);
  } else {
    first = await d.store.findInvoice(userId, cardId, ref);
  }

  const total = entry.installmentTotal ?? 0;
  const number = entry.installmentNumber ?? 0;
  const isInstallment = type === "expense" && total > 1 && number >= 1;
  const mode = isInstallment ? (p.installments ?? (number === 1 ? "all" : "this")) : null;
  const wholePurchase = mode === "all" || (mode === "thisAndRest" && number === 1);
  const count = !isInstallment
    ? 1
    : wholePurchase
      ? total
      : mode === "thisAndRest"
        ? total - number + 1
        : 1;

  // Efeito em cada fatura que vai receber uma linha (fatura paga/parcial/vencida pede confirmação).
  const invoiceAt = async (j: number): Promise<InvoiceInfo | null> =>
    j === 0 ? first : d.store.findInvoice(userId, cardId, addMonthsRef(ref, j));
  const delta = type === "expense" ? amount : -amount;
  const risks: string[] = [];
  for (let j = 0; j < count; j++) {
    const inv = await invoiceAt(j);
    const msg = inv ? describeRisk(inv, delta) : null;
    if (msg) risks.push(msg);
  }
  if (risks.length > 0 && !p.confirmedRisk) return fail(risks.join(" "));

  const invoiceIdAt = async (j: number) =>
    (await invoiceAt(j))?.id ??
    (await d.ensureInvoice(userId, cardId, addMonthsRef(ref, j), card.closingDay, card.dueDay));
  const firstInvoiceId = await invoiceIdAt(0);

  if (!isInstallment) {
    const r = await d.createTransaction(
      userId,
      {
        type,
        accountId: null,
        creditCardId: cardId,
        invoiceId: firstInvoiceId,
        categories: p.categories,
        isPaid: true,
        description: name,
        amountCents: amount,
        date,
        notes: p.notes ?? "",
        tags,
      },
      { ...origin, invoiceId: firstInvoiceId },
    );
    if (!r.ok) return fail(r.error);
    created.push(...r.data.ids);
    return finish(r.data.ids, null);
  }

  // Compra inteira (1/N): o núcleo divide o total; as demais parcelas nascem previstas.
  if (wholePurchase) {
    const r = await d.createInstallments(
      userId,
      {
        creditCardId: cardId,
        invoiceId: firstInvoiceId,
        categories: p.categories.map((c) => ({ ...c, amountCents: c.amountCents * total })),
        description: name,
        amountCents: amount * total,
        date,
        notes: p.notes ?? null,
        tags,
        installmentTotal: total,
      },
      origin,
    );
    created.push(...r.ids);
    if (r.ids.length === 0) return fail("Falha ao criar o parcelamento.");
    return finish(r.ids, mode);
  }

  // Parcela k > 1 (ou só a k): cria a mais antiga, corrige a data de compra (o trigger só
  // roda no INSERT) e então as seguintes, apontando para ela.
  const bankPurchase = entry.purchaseDate ?? addMonthsDate(date, -(number - 1));
  for (let j = 0; j < count; j++) {
    const num = number + j;
    const rowDate = addMonthsDate(date, j);
    const id = await d.insertInstallmentRow(
      userId,
      {
        creditCardId: cardId,
        invoiceId: j === 0 ? firstInvoiceId : await invoiceIdAt(j),
        description: `${name} (${num}/${total})`,
        amountCents: amount,
        date: rowDate,
        purchaseDate: bankPurchase,
        categories: p.categories,
        installmentNumber: num,
        installmentTotal: total,
        installmentOfId: j === 0 ? null : (created[0] ?? null),
        type: "expense",
      },
      j === 0 ? { ...origin, tags, notes: p.notes ?? null } : { tags },
    );
    created.push(id);
    if (j === 0 && bankPurchase !== rowDate) await d.setPurchaseDate(userId, id, bankPurchase);
  }
  return finish([...created], mode);
}
