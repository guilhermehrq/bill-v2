type Env = Record<string, string | undefined>;

export type PluggyConfig = {
  enabled: boolean;
  clientId: string | null;
  clientSecret: string | null;
  allowedUserId: string | null;
};

export function getPluggyConfig(env: Env = process.env): PluggyConfig {
  const clientId = env.PLUGGY_CLIENT_ID?.trim() || null;
  const clientSecret = env.PLUGGY_CLIENT_SECRET?.trim() || null;
  return {
    enabled: clientId !== null && clientSecret !== null,
    clientId,
    clientSecret,
    allowedUserId: env.PLUGGY_ALLOWED_USER_ID?.trim() || null,
  };
}

// A integração é de uso pessoal: só o usuário do PLUGGY_ALLOWED_USER_ID a enxerga.
export function isPluggyUser(userId: string, env: Env = process.env): boolean {
  const cfg = getPluggyConfig(env);
  return cfg.enabled && cfg.allowedUserId !== null && cfg.allowedUserId === userId;
}
