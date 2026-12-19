import type { BankEntryRow } from "@/db/schema";
import { todayInSaoPaulo } from "@/features/ai/today";
import { dbAnalyzeStore, type AnalyzeStore } from "./analyze-store";
import {
  assignCandidates,
  loadCandidates as dbLoadCandidates,
  type CandidateTx,
  type ScoredCandidate,
} from "./candidates";
import { scoreCandidate, type Band } from "./score";
import { detectSpecialCase, type SpecialCtx, type SpecialSuggestion } from "./special-cases";
import { loadSpecialCtx as dbLoadSpecialCtx } from "./special-queries";
import { suggestName, type NameSuggestion, type SuggestDeps } from "./suggest-name";
import { dbSuggestDeps } from "./suggest-queries";

export type { AnalyzeStore };

export type Suggestion = {
  action:
    | "link"
    | "create"
    | "createInstallments"
    | "createOneInstallment"
    | "transfer"
    | "payInvoice"
    | "ignorePayment"
    | "invoiceShort"
    | "createRefund"
    | "ignore";
  confidence: Band;
  candidates: ScoredCandidate[];
  name: string | null;
  categoryId: string | null;
  origin: string;
  invoiceId?: string;
  pairEntryId?: string;
  destinationAccountId?: string | null;
  offerRest?: { from: number; total: number };
  missingCents?: number;
  likelyPurchaseId?: string | null;
  linkToTransactionId?: string;
};

export interface AnalyzeDeps {
  store: AnalyzeStore;
  suggest: SuggestDeps;
  loadCandidates: (userId: string, entry: BankEntryRow, cutoff: string) => Promise<CandidateTx[]>;
  loadSpecialCtx: (
    userId: string,
    entry: BankEntryRow,
    hasLinkCandidate: boolean,
  ) => Promise<SpecialCtx>;
  today?: string;
}

const defaultDeps = (): AnalyzeDeps => ({
  store: dbAnalyzeStore,
  suggest: dbSuggestDeps,
  loadCandidates: dbLoadCandidates,
  loadSpecialCtx: dbLoadSpecialCtx,
});

function scoreAll(entry: BankEntryRow, txs: CandidateTx[]): ScoredCandidate[] {
  const out: ScoredCandidate[] = [];
  for (const t of txs) {
    const r = scoreCandidate({
      entry: {
        effectiveDate: entry.effectiveDate,
        amountCents: entry.amountCents,
        merchantKey: entry.merchantKey,
        installmentNumber: entry.installmentNumber,
        installmentTotal: entry.installmentTotal,
        direction: entry.direction as "in" | "out",
      },
      candidate: {
        date: t.date,
        amountCents: t.amountCents,
        description: t.description,
        installmentNumber: t.installmentNumber,
        installmentTotal: t.installmentTotal,
        isPlanned: t.isPlanned,
        ...(t.invoiceReferenceMonth ? { invoiceMonthDate: t.invoiceReferenceMonth } : {}),
      },
    });
    if (r) out.push({ transactionId: t.id, ...r });
  }
  return out;
}

function fromSpecial(s: SpecialSuggestion, name: NameSuggestion): Suggestion {
  const base: { candidates: ScoredCandidate[]; name: string | null; categoryId: string | null } = {
    candidates: [],
    name: null,
    categoryId: null,
  };
  switch (s.action) {
    case "payInvoice":
      return {
        ...base,
        action: "payInvoice",
        confidence: "high",
        origin: "pagamento de fatura",
        invoiceId: s.invoiceId,
        ...(s.linkToTransactionId ? { linkToTransactionId: s.linkToTransactionId } : {}),
        ...(s.pairEntryId ? { pairEntryId: s.pairEntryId } : {}),
      };
    case "invoiceShort":
      return {
        ...base,
        action: "invoiceShort",
        confidence: "high",
        origin: "valor acima do saldo da fatura",
        invoiceId: s.invoiceId,
        missingCents: s.missingCents,
      };
    case "ignorePayment":
      return {
        ...base,
        action: "ignorePayment",
        confidence: "high",
        origin: "crédito do pagamento da fatura",
        pairEntryId: s.pairEntryId,
      };
    case "transfer":
      return {
        ...base,
        action: "transfer",
        confidence: s.pairEntryId ? "high" : "low",
        origin: s.pairEntryId ? "par encontrado na outra conta" : "parece uma transferência",
        ...(s.pairEntryId ? { pairEntryId: s.pairEntryId } : {}),
        destinationAccountId: s.destinationAccountId,
      };
    case "createRefund":
      return {
        ...base,
        action: "createRefund",
        confidence: s.likelyPurchaseId ? "medium" : "low",
        origin: "estorno de compra recente",
        name: name.name,
        categoryId: name.categoryId,
        likelyPurchaseId: s.likelyPurchaseId,
      };
    case "createInstallments":
    case "createOneInstallment":
      return {
        ...base,
        action: s.action,
        confidence: name.confidence,
        origin: name.origin,
        name: name.name,
        categoryId: name.categoryId,
        ...(s.action === "createOneInstallment" && s.offerRest ? { offerRest: s.offerRest } : {}),
      };
  }
}

export async function analyzeEntries(
  userId: string,
  entryIds: string[],
  deps: AnalyzeDeps = defaultDeps(),
): Promise<void> {
  const today = deps.today ?? todayInSaoPaulo();
  const loaded = (await deps.store.loadEntries(userId, entryIds))
    .filter(
      ({ entry }) => entry.userId === userId && entry.status === "pending" && entry.date <= today,
    )
    .sort(
      (a, b) => a.entry.date.localeCompare(b.entry.date) || a.entry.id.localeCompare(b.entry.id),
    );

  // 1ª passada: candidatos pontuados e atribuição sem disputa.
  const failed = new Set<string>();
  const scored: { entryId: string; candidates: ScoredCandidate[] }[] = [];
  for (const { entry, cutoff } of loaded) {
    try {
      scored.push({
        entryId: entry.id,
        candidates: scoreAll(entry, await deps.loadCandidates(userId, entry, cutoff)),
      });
    } catch {
      failed.add(entry.id);
    }
  }
  const assigned = assignCandidates(scored);

  // 2ª passada: caso especial → vínculo → criar.
  for (const { entry } of loaded) {
    if (failed.has(entry.id)) {
      await deps.store.saveSuggestion(userId, entry.id, null, null);
      continue;
    }
    try {
      const cands = assigned.get(entry.id) ?? [];
      let name: NameSuggestion | null = null;
      const getName = async () =>
        (name ??= await suggestName({
          userId,
          entry: {
            merchantKey: entry.merchantKey,
            descriptionRaw: entry.descriptionRaw,
            accountId: entry.accountId,
            creditCardId: entry.creditCardId,
            pluggyCategory: pluggyCategoryOf(entry),
          },
          deps: deps.suggest,
        }));

      const ctx = await deps.loadSpecialCtx(userId, entry, cands.length > 0);
      const special = detectSpecialCase(
        {
          id: entry.id,
          accountId: entry.accountId,
          creditCardId: entry.creditCardId,
          amountCents: entry.amountCents,
          direction: entry.direction as "in" | "out",
          effectiveDate: entry.effectiveDate,
          descriptionRaw: entry.descriptionRaw,
          merchantKey: entry.merchantKey,
          installmentNumber: entry.installmentNumber,
          installmentTotal: entry.installmentTotal,
        },
        ctx,
      );

      let suggestion: Suggestion;
      if (special) {
        const needsName = ["createRefund", "createInstallments", "createOneInstallment"].includes(
          special.action,
        );
        suggestion = fromSpecial(special, needsName ? await getName() : EMPTY_NAME);
      } else if (cands.length > 0) {
        suggestion = {
          action: "link",
          confidence: cands[0]!.band,
          candidates: cands,
          name: null,
          categoryId: null,
          origin: "lançamento parecido no Bill",
        };
      } else {
        const n = await getName();
        suggestion = {
          action: "create",
          confidence: n.confidence,
          candidates: [],
          name: n.name,
          categoryId: n.categoryId,
          origin: n.origin,
        };
      }
      if (name && (name as NameSuggestion).ruleId && suggestion.action !== "link") {
        await deps.store.recordRuleHit(userId, (name as NameSuggestion).ruleId!);
      }
      await deps.store.saveSuggestion(userId, entry.id, suggestion, suggestion.pairEntryId ?? null);
    } catch {
      await deps.store.saveSuggestion(userId, entry.id, null, null);
    }
  }
}

const EMPTY_NAME: NameSuggestion = { name: "", categoryId: null, confidence: "low", origin: "" };

function pluggyCategoryOf(entry: BankEntryRow): string | null {
  const raw = entry.raw as { category?: unknown } | null;
  return raw && typeof raw.category === "string" ? raw.category : null;
}
