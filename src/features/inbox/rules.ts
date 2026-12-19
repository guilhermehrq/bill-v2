// Regras "aplicar sempre" (spec §5): descrição do banco -> nome e categoria do Bill.
// Núcleo puro com repositório injetado; a implementação com `db` está em rules-store.ts.
import { merchantKey } from "./merchant-key";

export type RuleRecord = {
  id: string;
  matchKey: string;
  matchType: "exact" | "contains";
  displayName: string;
  categoryId: string | null;
  appliesTo: string;
  hits: number;
  lastUsedAt: Date | null;
};

export type RuleInput = {
  matchKey: string;
  matchType: "exact" | "contains";
  displayName: string;
  categoryId: string | null;
  appliesTo: string;
};

export interface RulesStore {
  list(userId: string): Promise<RuleRecord[]>;
  findByKey(
    userId: string,
    matchKey: string,
    matchType: "exact" | "contains",
    appliesTo: string,
  ): Promise<RuleRecord | null>;
  insert(userId: string, values: RuleInput): Promise<RuleRecord>;
  update(userId: string, id: string, patch: Partial<RuleInput>): Promise<RuleRecord | null>;
  remove(userId: string, id: string): Promise<boolean>;
  ownsCategory(userId: string, categoryId: string): Promise<boolean>;
  /** Conta ou cartão do usuário. */
  ownsDestination(userId: string, id: string): Promise<boolean>;
}

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const SCOPES = new Set(["any", "account", "card"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const norm = (s: string) => s.trim().toLowerCase();

// A oferta "aplicar sempre" só aparece quando o usuário mudou o nome ou a categoria sugeridos.
export function shouldOfferRule(
  suggested: { name: string | null; categoryId: string | null } | null,
  final: { name: string; categoryId: string | null },
): boolean {
  if (!suggested) return false;
  const nameChanged = norm(suggested.name ?? "") !== norm(final.name);
  return nameChanged || (suggested.categoryId ?? null) !== (final.categoryId ?? null);
}

async function checkRefs(
  userId: string,
  v: { categoryId?: string | null; appliesTo?: string },
  store: RulesStore,
): Promise<string | null> {
  if (v.categoryId && !(await store.ownsCategory(userId, v.categoryId))) {
    return "Categoria não encontrada.";
  }
  if (v.appliesTo !== undefined && !SCOPES.has(v.appliesTo)) {
    if (!UUID.test(v.appliesTo) || !(await store.ownsDestination(userId, v.appliesTo))) {
      return "Conta ou cartão não encontrado.";
    }
  }
  return null;
}

export async function saveRule(
  userId: string,
  input: RuleInput,
  store: RulesStore,
): Promise<Result<{ id: string; created: boolean }>> {
  const matchKey = merchantKey(input.matchKey);
  if (!matchKey) return fail("Informe o trecho da descrição do banco.");
  const displayName = input.displayName.trim();
  if (!displayName) return fail("Informe o nome.");
  const bad = await checkRefs(userId, input, store);
  if (bad) return fail(bad);

  const existing = await store.findByKey(userId, matchKey, input.matchType, input.appliesTo);
  if (existing) {
    const r = await store.update(userId, existing.id, {
      displayName,
      categoryId: input.categoryId,
    });
    if (!r) return fail("Regra não encontrada.");
    return { ok: true, data: { id: r.id, created: false } };
  }
  const r = await store.insert(userId, { ...input, matchKey, displayName });
  return { ok: true, data: { id: r.id, created: true } };
}

export async function updateRule(
  userId: string,
  id: string,
  patch: Partial<RuleInput>,
  store: RulesStore,
): Promise<Result> {
  const next: Partial<RuleInput> = { ...patch };
  if (patch.matchKey !== undefined) {
    next.matchKey = merchantKey(patch.matchKey);
    if (!next.matchKey) return fail("Informe o trecho da descrição do banco.");
  }
  if (patch.displayName !== undefined) {
    next.displayName = patch.displayName.trim();
    if (!next.displayName) return fail("Informe o nome.");
  }
  const bad = await checkRefs(userId, next, store);
  if (bad) return fail(bad);
  try {
    const r = await store.update(userId, id, next);
    return r ? { ok: true, data: undefined } : fail("Regra não encontrada.");
  } catch {
    return fail("Já existe uma regra com essa chave.");
  }
}

export async function deleteRule(userId: string, id: string, store: RulesStore): Promise<Result> {
  return (await store.remove(userId, id))
    ? { ok: true, data: undefined }
    : fail("Regra não encontrada.");
}

export async function listRules(userId: string, store: RulesStore): Promise<Result<RuleRecord[]>> {
  return { ok: true, data: await store.list(userId) };
}
