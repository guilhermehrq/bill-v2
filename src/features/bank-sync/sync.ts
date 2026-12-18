import { format, subDays, subMonths } from "date-fns";
import type { BankConnectionRow, BankEntryRow } from "@/db/schema";
import { merchantKey } from "@/features/inbox/merchant-key";
import { decideUpsert } from "./entry-diff";
import { entryHash, normalizeTransaction, type NormalizedEntry } from "./normalize";
import type { PluggyClient, PluggyTransaction } from "./pluggy-client";
import type { MappingRow, SyncStore } from "./sync-store";

export interface SyncSummary {
  read: number;
  inserted: number;
  refreshed: number;
  changed: number;
  missing: number;
  superseded: number;
  skippedBeforeCutoff: number;
  status: "ok" | "expired" | "error";
}

export interface SyncDeps {
  store: SyncStore;
  client: PluggyClient;
  now?: Date;
  // Análise das entradas novas ou refeitas (só grava sugestões na caixa).
  analyze?: (userId: string, entryIds: string[]) => Promise<void>;
}

const EXPIRED_ITEM_STATUSES = new Set(["LOGIN_ERROR", "USER_AUTHORIZATION_EXPIRED"]);
const MISSING_THRESHOLD = 2;
const REVIEW_DAYS = 45;
const OVERLAP_DAYS = 2;
// Primeira leitura volta além do corte: parcela k>1 de compra antiga tem a data da compra.
const FIRST_READ_LOOKBACK_MONTHS = 12;
const FAR_PAST = "0000-01-01";

const ymd = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d);
const emptySummary = (): SyncSummary => ({
  read: 0,
  inserted: 0,
  refreshed: 0,
  changed: 0,
  missing: 0,
  superseded: 0,
  skippedBeforeCutoff: 0,
  status: "ok",
});

function entryValues(
  e: NormalizedEntry,
  conn: BankConnectionRow,
  m: MappingRow,
  tx: PluggyTransaction,
) {
  return {
    userId: conn.userId,
    connectionId: conn.id,
    mappingId: m.id,
    externalId: e.externalId,
    providerId: e.providerId,
    fingerprint: e.fingerprint,
    accountId: m.targetType === "account" ? m.targetId : null,
    creditCardId: m.targetType === "card" ? m.targetId : null,
    date: e.date,
    purchaseDate: e.purchaseDate,
    effectiveDate: e.effectiveDate,
    amountCents: e.amountCents,
    direction: e.direction,
    descriptionRaw: e.descriptionRaw,
    merchantKey: merchantKey(e.descriptionRaw),
    installmentNumber: e.installmentNumber,
    installmentTotal: e.installmentTotal,
    bankStatus: e.bankStatus,
    raw: tx,
    lastPayloadHash: entryHash(e),
  };
}

async function syncMapping(
  conn: BankConnectionRow,
  m: MappingRow,
  item: { status: string },
  deps: SyncDeps & { now: Date },
  sum: SyncSummary,
  touched: string[],
): Promise<void> {
  const { store, client, now } = deps;
  const cutoff = m.cutoffDate ?? FAR_PAST;
  const today = ymd(now);
  const reviewFrom = format(subDays(new Date(`${today}T12:00:00`), REVIEW_DAYS), "yyyy-MM-dd");
  // Primeira leitura (sem last_sync_at) vai do corte; depois, a janela de revisão de 45 dias.
  const dateFrom = conn.lastSyncAt ? (cutoff > reviewFrom ? cutoff : reviewFrom) : cutoff;
  // A data efetiva (e não a repetida pelo emissor) é que o decideUpsert compara com o corte.
  const readFrom = conn.lastSyncAt
    ? dateFrom
    : cutoff === FAR_PAST
      ? cutoff
      : format(subMonths(new Date(`${cutoff}T12:00:00`), FIRST_READ_LOOKBACK_MONTHS), "yyyy-MM-dd");
  const createdAtFrom = conn.lastSyncAt
    ? format(subDays(conn.lastSyncAt, OVERLAP_DAYS), "yyyy-MM-dd")
    : undefined;

  const byId = new Map<string, PluggyTransaction>();
  if (createdAtFrom) {
    for (const t of await client.listTransactions({ accountId: m.sourceValue, createdAtFrom })) {
      byId.set(t.id, t);
    }
  }
  for (const t of await client.listTransactions({ accountId: m.sourceValue, dateFrom: readFrom })) {
    byId.set(t.id, t);
  }

  const seen = new Set<string>();
  for (const tx of byId.values()) {
    sum.read++;
    seen.add(tx.id);
    const e = normalizeTransaction(tx, { accountKey: m.id });
    const stored = await store.findEntry(conn.id, tx.id);
    // Ignorada por sumiço (automática) que reapareceu: volta a ser pendente, como se nunca tivesse saído.
    const autoGone =
      stored?.status === "ignored" &&
      (stored.resolution as { auto?: string } | null)?.auto === "sumiu";
    const existing = autoGone ? ({ ...stored!, status: "pending" } as BankEntryRow) : stored;
    let byFp = existing
      ? null
      : await store.findResolvedByFingerprint(conn.id, e.fingerprint, tx.id);
    // Só herda de uma entrada que o banco deixou de enviar (renovação). Se a antiga ainda está na
    // leitura, esta é outra compra idêntica e entra como pendente.
    if (byFp && byId.has(byFp.externalId)) byFp = null;
    const d = decideUpsert({ incoming: e, existing, resolvedByFingerprint: byFp, cutoff });
    const reappeared = existing?.status === "missing";
    const basePatch = (): Partial<BankEntryRow> => ({
      lastSeenAt: now,
      missingCount: 0,
      ...(autoGone ? { status: "pending" as const, resolution: null, resolvedAt: null } : {}),
      ...(reappeared
        ? { status: (existing!.previousStatus ?? "pending") as BankEntryRow["status"] }
        : {}),
    });

    switch (d.kind) {
      case "skip-before-cutoff":
        sum.skippedBeforeCutoff++;
        break;
      case "insert":
        touched.push(
          (await store.insertEntry({ ...entryValues(e, conn, m, tx), status: "pending" })).id,
        );
        sum.inserted++;
        break;
      case "inherit": {
        const old = byFp!;
        const status = old.status === "changed" ? (old.previousStatus ?? "linked") : old.status;
        const created = await store.insertEntry({
          ...entryValues(e, conn, m, tx),
          status,
          resolvedTransactionId: old.resolvedTransactionId,
          resolvedAt: old.resolvedAt,
          resolution: old.resolution,
          pairEntryId: old.pairEntryId,
        });
        if (old.resolvedTransactionId) {
          await store.relinkTransaction(old.resolvedTransactionId, tx.id);
        }
        await store.markSuperseded(old.id, created.id);
        sum.superseded++;
        break;
      }
      case "refresh-pending":
        touched.push(existing!.id);
        if (entryHash(e) !== existing!.lastPayloadHash) sum.refreshed++;
        await store.updateEntry(existing!.id, {
          date: e.date,
          purchaseDate: e.purchaseDate,
          effectiveDate: e.effectiveDate,
          amountCents: e.amountCents,
          descriptionRaw: e.descriptionRaw,
          merchantKey: merchantKey(e.descriptionRaw),
          bankStatus: e.bankStatus,
          lastPayloadHash: entryHash(e),
          raw: tx,
          ...basePatch(),
        });
        break;
      case "silent-update":
        sum.refreshed++;
        await store.updateEntry(existing!.id, {
          bankStatus: e.bankStatus,
          lastPayloadHash: entryHash(e),
          raw: tx,
          ...basePatch(),
        });
        break;
      case "changed":
        sum.changed++;
        await store.updateEntry(existing!.id, {
          status: "changed",
          previousStatus:
            reappeared || existing!.status === "changed"
              ? existing!.previousStatus
              : existing!.status,
          changeBefore: d.before,
          changeAfter: d.after,
          bankStatus: e.bankStatus,
          lastPayloadHash: entryHash(e),
          raw: tx,
          lastSeenAt: now,
          missingCount: 0,
        });
        break;
      case "unchanged":
        await store.updateEntry(existing!.id, basePatch());
        break;
    }
  }

  // Sumiço só conta com leitura bem-sucedida e item atualizado.
  if (item.status !== "UPDATED") return;
  for (const row of await store.listWindowEntries(m.id, dateFrom)) {
    if (seen.has(row.externalId)) continue;
    if (!["pending", "linked", "created", "changed"].includes(row.status)) continue;
    const count = row.missingCount + 1;
    if (count < MISSING_THRESHOLD) {
      await store.updateEntry(row.id, { missingCount: count });
    } else if (row.status === "pending") {
      await store.updateEntry(row.id, {
        missingCount: count,
        status: "ignored",
        resolution: { auto: "sumiu" },
        resolvedAt: now,
      });
      sum.missing++;
    } else {
      await store.updateEntry(row.id, {
        missingCount: count,
        status: "missing",
        previousStatus: row.status,
      });
      sum.missing++;
    }
  }
}

export async function syncConnection(connectionId: string, deps: SyncDeps): Promise<SyncSummary> {
  const full = { ...deps, now: deps.now ?? new Date() };
  const { store, client, now } = full;
  const sum = emptySummary();
  const conn = await store.getConnection(connectionId);
  if (!conn) return { ...sum, status: "error" };

  let item;
  try {
    item = await client.getItem(conn.externalItemId);
  } catch (err) {
    await store.saveConnectionState(conn.id, { status: "error", lastError: describe(err) });
    return { ...sum, status: "error" };
  }

  const consentPast = item.consentExpiresAt !== null && new Date(item.consentExpiresAt) < now;
  if (EXPIRED_ITEM_STATUSES.has(item.status) || consentPast) {
    await store.saveConnectionState(conn.id, {
      status: "expired",
      consentExpiresAt: item.consentExpiresAt ? new Date(item.consentExpiresAt) : null,
    });
    return { ...sum, status: "expired" };
  }

  const importId = await store.createImportRecord(
    conn.userId,
    `${conn.institutionName} · ${ymd(now)}`,
  );
  let errors = 0;
  const touched: string[] = [];
  for (const m of await store.listMappings(conn.id)) {
    if (m.targetType !== "account" && m.targetType !== "card") continue;
    try {
      await syncMapping(conn, m, item, full, sum, touched);
    } catch (err) {
      errors++;
      sum.status = "error";
      await store.saveConnectionState(conn.id, { lastError: describe(err) });
    }
  }

  if (deps.analyze) {
    try {
      const waiting = await store.listPendingWithoutSuggestion(conn.id);
      await deps.analyze(conn.userId, [...new Set([...touched, ...waiting.map((w) => w.id)])]);
    } catch {
      // A análise é só uma dica: se falhar, as entradas seguem na caixa sem sugestão.
    }
  }

  await store.saveConnectionState(conn.id, {
    status: errors > 0 ? "error" : "active",
    consentExpiresAt: item.consentExpiresAt ? new Date(item.consentExpiresAt) : null,
    institutionName: item.connector.name,
    lastSyncImportId: importId,
    ...(errors > 0 ? {} : { lastSyncAt: now, lastError: null }),
  });
  await store.finishImportRecord(importId, {
    rowCount: sum.read,
    importedCount: sum.inserted,
    skippedCount: sum.skippedBeforeCutoff,
    errorCount: errors,
    status: errors > 0 ? "partial_failure" : "success",
  });
  return sum;
}

export async function syncAll(deps: SyncDeps, userId?: string): Promise<SyncSummary[]> {
  const out: SyncSummary[] = [];
  for (const conn of await deps.store.listActiveConnections(userId)) {
    try {
      out.push(await syncConnection(conn.id, deps));
    } catch {
      out.push({ ...emptySummary(), status: "error" });
    }
  }
  return out;
}

// Mensagem curta e segura: nunca o corpo da resposta nem credenciais.
function describe(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 300) : "erro desconhecido";
}
