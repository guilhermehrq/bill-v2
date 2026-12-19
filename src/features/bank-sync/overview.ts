// Visão para a tela de conexões. Nunca inclui `raw` nem credenciais.
export type ConnectionOverview = {
  id: string;
  institutionName: string;
  institutionLogoUrl: string | null;
  status: string;
  lastSyncAt: Date | null;
  lastError: string | null;
  consentExpiresAt: Date | null;
  daysToExpire: number | null;
  pending: number;
  mappings: {
    id: string;
    pluggyAccountId: string;
    label: string | null;
    targetType: string;
    targetId: string | null;
    cutoffDate: string | null;
  }[];
};

type ConnRow = {
  id: string;
  institutionName: string;
  institutionLogoUrl: string | null;
  status: string;
  lastSyncAt: Date | null;
  lastError: string | null;
  consentExpiresAt: Date | null;
  externalItemId?: string;
};
export type MapRow = {
  connectionId: string;
  id: string;
  externalLabel: string | null;
  targetType: string;
  targetId: string | null;
  cutoffDate: string | null;
  sourceValue: string;
};

export function buildOverview(
  conns: ConnRow[],
  maps: MapRow[],
  pending: Map<string, number>,
  now: Date,
): ConnectionOverview[] {
  return conns.map((c) => ({
    id: c.id,
    institutionName: c.institutionName,
    institutionLogoUrl: c.institutionLogoUrl,
    status: c.status,
    lastSyncAt: c.lastSyncAt,
    lastError: c.lastError,
    consentExpiresAt: c.consentExpiresAt,
    daysToExpire: c.consentExpiresAt
      ? Math.ceil((c.consentExpiresAt.getTime() - now.getTime()) / 86_400_000)
      : null,
    pending: pending.get(c.id) ?? 0,
    mappings: maps
      .filter((m) => m.connectionId === c.id)
      .map((m) => ({
        id: m.id,
        pluggyAccountId: m.sourceValue,
        label: m.externalLabel,
        targetType: m.targetType,
        targetId: m.targetId,
        cutoffDate: m.cutoffDate,
      })),
  }));
}
