import type { PluggyAccount, PluggyClient, PluggyItem } from "./pluggy-client";
import type { ConfirmRenewalInput, RenewInput, SaveMappingInput } from "./schemas";
import { saveMappingSchema } from "./schemas";

export type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

export type MappingInfo = {
  id: string;
  sourceType: "account" | "card" | "category";
  sourceValue: string;
  externalLabel: string | null;
};

// Acesso a dados das conexões: toda função recebe o userId e filtra por ele.
export interface ConnectionsRepo {
  findConnection(
    userId: string,
    connectionId: string,
  ): Promise<{ id: string; externalItemId: string; institutionName: string } | null>;
  findConnectionByItem(userId: string, itemId: string): Promise<{ id: string } | null>;
  insertConnection(
    userId: string,
    v: {
      externalItemId: string;
      institutionName: string;
      institutionLogoUrl: string | null;
      consentExpiresAt: Date | null;
    },
  ): Promise<{ id: string }>;
  listMappings(userId: string, connectionId: string): Promise<MappingInfo[]>;
  upsertMapping(
    userId: string,
    v: {
      connectionId: string;
      sourceType: "account" | "card";
      sourceValue: string;
      targetType: "account" | "card" | "ignore";
      targetId: string | null;
      cutoffDate: string;
      externalLabel: string;
    },
  ): Promise<void>;
  ownsAccount(userId: string, id: string): Promise<boolean>; // do usuário e não arquivada
  ownsCard(userId: string, id: string): Promise<boolean>;
  applyRenewal(
    userId: string,
    connectionId: string,
    v: {
      newItemId: string;
      institutionName: string;
      consentExpiresAt: Date | null;
      mappings: { mappingId: string; newSourceValue: string }[];
    },
  ): Promise<void>;
}

export interface ConnDeps {
  client: PluggyClient;
  repo: ConnectionsRepo;
  now?: Date;
}

const last4 = (n: string | null) => (n ?? "").replace(/\D/g, "").slice(-4);

export function accountLabel(a: PluggyAccount): string {
  const digits = last4(a.number);
  return `${a.marketingName ?? a.name}${digits ? ` ••${digits}` : ""}`;
}

function monthStartInSaoPaulo(now: Date): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  return `${today.slice(0, 7)}-01`;
}

async function fetchItem(client: PluggyClient, itemId: string): Promise<PluggyItem | null> {
  try {
    return await client.getItem(itemId);
  } catch {
    return null;
  }
}

export async function addConnection(
  userId: string,
  itemId: string,
  { client, repo }: ConnDeps,
): Promise<Result<{ connectionId: string }>> {
  if (await repo.findConnectionByItem(userId, itemId)) {
    return { ok: false, error: "Este item já está conectado." };
  }
  const item = await fetchItem(client, itemId);
  if (!item)
    return { ok: false, error: "Não encontramos esse item no Meu Pluggy. Confira o itemId." };
  const row = await repo.insertConnection(userId, {
    externalItemId: item.id,
    institutionName: item.connector.name,
    institutionLogoUrl: item.connector.imageUrl,
    consentExpiresAt: item.consentExpiresAt ? new Date(item.consentExpiresAt) : null,
  });
  return { ok: true, data: { connectionId: row.id } };
}

export async function listPluggyAccounts(
  userId: string,
  connectionId: string,
  { client, repo }: ConnDeps,
): Promise<Result<{ id: string; type: "BANK" | "CREDIT"; label: string }[]>> {
  const conn = await repo.findConnection(userId, connectionId);
  if (!conn) return { ok: false, error: "Conexão não encontrada." };
  try {
    const accounts = await client.listAccounts(conn.externalItemId);
    return {
      ok: true,
      data: accounts.map((a) => ({ id: a.id, type: a.type, label: accountLabel(a) })),
    };
  } catch {
    return { ok: false, error: "Não foi possível ler as contas do item." };
  }
}

export async function saveMapping(
  userId: string,
  input: SaveMappingInput,
  { client, repo, now = new Date() }: ConnDeps,
): Promise<Result> {
  const parsed = saveMappingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos (confira a data de corte)." };
  const { connectionId, pluggyAccountId, target, cutoffDate } = parsed.data;

  const conn = await repo.findConnection(userId, connectionId);
  if (!conn) return { ok: false, error: "Conexão não encontrada." };
  let accounts: PluggyAccount[];
  try {
    accounts = await client.listAccounts(conn.externalItemId);
  } catch {
    return { ok: false, error: "Não foi possível ler as contas do item." };
  }
  const pa = accounts.find((a) => a.id === pluggyAccountId);
  if (!pa) return { ok: false, error: "Conta não encontrada neste item." };

  const sourceType = pa.type === "BANK" ? "account" : "card";
  if (target !== "ignore") {
    if (target.type !== sourceType) {
      return {
        ok: false,
        error:
          pa.type === "BANK"
            ? "Conta bancária só liga a uma conta."
            : "Cartão só liga a um cartão.",
      };
    }
    const owns =
      target.type === "account"
        ? await repo.ownsAccount(userId, target.id)
        : await repo.ownsCard(userId, target.id);
    if (!owns) return { ok: false, error: "Destino inválido ou arquivado." };
  }

  await repo.upsertMapping(userId, {
    connectionId,
    sourceType,
    sourceValue: pluggyAccountId,
    targetType: target === "ignore" ? "ignore" : target.type,
    targetId: target === "ignore" ? null : target.id,
    cutoffDate: cutoffDate ?? monthStartInSaoPaulo(now),
    externalLabel: accountLabel(pa),
  });
  return { ok: true, data: undefined };
}

type Renewal = {
  matched: { oldPluggyAccountId: string; newPluggyAccountId: string }[];
  needsConfirmation: { pluggyAccountId: string; candidates: { id: string; label: string }[] }[];
};

async function planRenewal(
  userId: string,
  input: RenewInput,
  { client, repo }: ConnDeps,
): Promise<
  Result<{ plan: Renewal; mappings: MappingInfo[]; item: PluggyItem; accounts: PluggyAccount[] }>
> {
  const conn = await repo.findConnection(userId, input.connectionId);
  if (!conn) return { ok: false, error: "Conexão não encontrada." };
  const taken = await repo.findConnectionByItem(userId, input.newItemId);
  if (taken && taken.id !== conn.id)
    return { ok: false, error: "Este item já está em outra conexão." };
  const item = await fetchItem(client, input.newItemId);
  if (!item) return { ok: false, error: "Não encontramos esse item no Meu Pluggy." };
  let accounts: PluggyAccount[];
  try {
    accounts = await client.listAccounts(input.newItemId);
  } catch {
    return { ok: false, error: "Não foi possível ler as contas do novo item." };
  }
  const mappings = (await repo.listMappings(userId, conn.id)).filter(
    (m) => m.sourceType !== "category",
  );
  const plan: Renewal = { matched: [], needsConfirmation: [] };
  for (const m of mappings) {
    const type = m.sourceType === "account" ? "BANK" : "CREDIT";
    const candidates = accounts.filter((a) => a.type === type);
    const same = candidates.filter(
      (a) =>
        m.externalLabel !== null && accountLabel(a).toLowerCase() === m.externalLabel.toLowerCase(),
    );
    if (same.length === 1) {
      plan.matched.push({ oldPluggyAccountId: m.sourceValue, newPluggyAccountId: same[0]!.id });
    } else {
      plan.needsConfirmation.push({
        pluggyAccountId: m.sourceValue,
        candidates: candidates.map((a) => ({ id: a.id, label: accountLabel(a) })),
      });
    }
  }
  return { ok: true, data: { plan, mappings, item, accounts } };
}

// Só calcula: nenhuma entrada nem mapeamento muda aqui.
export async function renewConnection(
  userId: string,
  input: RenewInput,
  deps: ConnDeps,
): Promise<Result<Renewal>> {
  const r = await planRenewal(userId, input, deps);
  return r.ok ? { ok: true, data: r.data.plan } : r;
}

export async function confirmRenewal(
  userId: string,
  input: ConfirmRenewalInput,
  deps: ConnDeps,
): Promise<Result> {
  const r = await planRenewal(userId, input, deps);
  if (!r.ok) return r;
  const { plan, mappings, item } = r.data;

  const resolved = new Map(plan.matched.map((m) => [m.oldPluggyAccountId, m.newPluggyAccountId]));
  for (const c of input.choices) {
    const pending = plan.needsConfirmation.find((n) => n.pluggyAccountId === c.oldPluggyAccountId);
    if (!pending || !pending.candidates.some((x) => x.id === c.newPluggyAccountId)) {
      return { ok: false, error: "Escolha inválida para a renovação." };
    }
    resolved.set(c.oldPluggyAccountId, c.newPluggyAccountId);
  }
  const newIds = [...resolved.values()];
  if (new Set(newIds).size !== newIds.length)
    return { ok: false, error: "Duas contas apontam para a mesma conta nova." };
  if (mappings.some((m) => !resolved.has(m.sourceValue))) {
    return { ok: false, error: "Confirme todas as contas antes de renovar." };
  }
  await deps.repo.applyRenewal(userId, input.connectionId, {
    newItemId: input.newItemId,
    institutionName: item.connector.name,
    consentExpiresAt: item.consentExpiresAt ? new Date(item.consentExpiresAt) : null,
    mappings: mappings.map((m) => ({
      mappingId: m.id,
      newSourceValue: resolved.get(m.sourceValue)!,
    })),
  });
  return { ok: true, data: undefined };
}
