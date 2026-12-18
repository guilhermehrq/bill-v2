import { analyzeEntries } from "@/features/inbox/analyze";
import { createPluggyClient } from "./pluggy-client";
import { getPluggyConfig } from "./config";
import { syncAll, type SyncSummary } from "./sync";
import { createDbSyncStore } from "./sync-store";

// Liga o sync às implementações reais (Drizzle e API da Pluggy).
export async function runSyncAll(userId?: string): Promise<SyncSummary[]> {
  const cfg = getPluggyConfig();
  if (!cfg.enabled) return [];
  return syncAll(
    {
      store: createDbSyncStore(),
      client: createPluggyClient(cfg),
      analyze: (uid, ids) => analyzeEntries(uid, ids),
    },
    userId,
  );
}
