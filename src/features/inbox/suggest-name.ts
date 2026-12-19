import { trigramSimilarity } from "@/lib/trigram";
import { merchantKey } from "./merchant-key";

export type NameSuggestion = {
  name: string;
  categoryId: string | null;
  confidence: "high" | "medium" | "low";
  origin: string;
  /** id da regra do usuário que venceu (para contar `hits`) */
  ruleId?: string;
};

export type RuleRow = {
  id?: string;
  matchKey: string;
  matchType: "exact" | "contains";
  displayName: string;
  categoryId: string | null;
  appliesTo: string; // 'any' | 'account' | 'card' | uuid da conta/cartão
};
export type ResolvedRow = { name: string; categoryId: string | null; resolvedAt: Date };
export type HistoryRow = { description: string; categoryId: string | null };

// Consultas injetáveis; a implementação real (sempre com eq(userId)) fica em suggest-queries.ts.
export interface SuggestDeps {
  loadRules(userId: string): Promise<RuleRow[]>;
  loadResolvedByKey(userId: string, merchantKey: string): Promise<ResolvedRow[]>;
  loadManualHistory(userId: string, merchantKey: string): Promise<HistoryRow[]>;
  loadCategoryMapping(userId: string, pluggyCategory: string): Promise<string | null>;
  similarity?: (a: string, b: string) => number;
}

const MEDIUM_SIMILARITY = 0.6;
const LOW_SIMILARITY = 0.4;

const stripInstallmentSuffix = (d: string) => d.replace(/\s*\(\d+\/\d+\)\s*$/, "");

export function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function ruleApplies(
  rule: RuleRow,
  e: { accountId: string | null; creditCardId: string | null },
): boolean {
  switch (rule.appliesTo) {
    case "any":
      return true;
    case "account":
      return e.accountId !== null;
    case "card":
      return e.creditCardId !== null;
    default:
      return rule.appliesTo === e.accountId || rule.appliesTo === e.creditCardId;
  }
}

export async function suggestName(input: {
  userId: string;
  entry: {
    merchantKey: string;
    descriptionRaw: string;
    accountId: string | null;
    creditCardId: string | null;
    pluggyCategory: string | null;
  };
  deps: SuggestDeps;
}): Promise<NameSuggestion> {
  const { userId, entry, deps } = input;
  const sim = deps.similarity ?? trigramSimilarity;

  // 1) Regra do usuário: exact antes de contains, a chave mais longa primeiro.
  const rules = (await deps.loadRules(userId))
    .filter((r) => r.matchKey !== "" && ruleApplies(r, entry))
    .filter((r) =>
      r.matchType === "exact"
        ? entry.merchantKey === r.matchKey
        : entry.merchantKey.includes(r.matchKey),
    )
    .sort(
      (a, b) =>
        Number(b.matchType === "exact") - Number(a.matchType === "exact") ||
        b.matchKey.length - a.matchKey.length,
    );
  const rule = rules[0];
  if (rule) {
    return {
      name: rule.displayName,
      categoryId: rule.categoryId,
      confidence: "high",
      origin: `regra: ${rule.matchKey} → ${rule.displayName}`,
      ...(rule.id ? { ruleId: rule.id } : {}),
    };
  }

  // 2) Entradas já resolvidas com o mesmo merchantKey.
  const resolved = await deps.loadResolvedByKey(userId, entry.merchantKey);
  if (resolved.length > 0) {
    const groups = new Map<
      string,
      { name: string; categoryId: string | null; count: number; last: number }
    >();
    for (const r of resolved) {
      const name = stripInstallmentSuffix(r.name);
      const k = `${name}\u0000${r.categoryId ?? ""}`;
      const g = groups.get(k) ?? { name, categoryId: r.categoryId, count: 0, last: 0 };
      g.count++;
      g.last = Math.max(g.last, r.resolvedAt.getTime());
      groups.set(k, g);
    }
    const best = [...groups.values()].sort((a, b) => b.count - a.count || b.last - a.last)[0]!;
    return {
      name: best.name,
      categoryId: best.categoryId,
      confidence: best.count >= 2 ? "high" : "medium",
      origin: best.count === 1 ? "como na última vez" : `como nas últimas ${best.count} vezes`,
    };
  }

  // 3) Histórico manual por trigrama.
  if (entry.merchantKey) {
    let top: { row: HistoryRow; score: number } | null = null;
    for (const row of await deps.loadManualHistory(userId, entry.merchantKey)) {
      const score = sim(entry.merchantKey, merchantKey(stripInstallmentSuffix(row.description)));
      if (!top || score > top.score) top = { row, score };
    }
    if (top && top.score >= LOW_SIMILARITY) {
      const name = stripInstallmentSuffix(top.row.description);
      return {
        name,
        categoryId: top.row.categoryId,
        confidence: top.score >= MEDIUM_SIMILARITY ? "medium" : "low",
        origin: `parecido com '${name}'`,
      };
    }
  }

  const fallbackName = titleCase(entry.merchantKey || entry.descriptionRaw);

  // 4) Categoria do Pluggy com mapeamento: só a categoria.
  if (entry.pluggyCategory) {
    const categoryId = await deps.loadCategoryMapping(userId, entry.pluggyCategory);
    if (categoryId) {
      return {
        name: fallbackName,
        categoryId,
        confidence: "low",
        origin: `categoria do banco: ${entry.pluggyCategory}`,
      };
    }
  }

  // 5) Nada: descrição limpa, sem categoria.
  return {
    name: fallbackName,
    categoryId: null,
    confidence: "low",
    origin: "sem histórico parecido",
  };
}
