export type AiConfig = {
  enabled: boolean;
  apiKey: string | undefined;
  model: string;
  billingEnabled: boolean;
  dailyPdfLimit: number;
  dailyChatLimit: number;
};

type Env = Record<string, string | undefined>;

const DEFAULT_MODEL = "gemini-2.5-flash";
const DEFAULT_PDF_LIMIT = 20;
const DEFAULT_CHAT_LIMIT = 100;

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function getAiConfig(env: Env = process.env): AiConfig {
  const apiKey = env.GEMINI_API_KEY?.trim() || undefined;
  return {
    enabled: apiKey !== undefined,
    apiKey,
    model: env.GEMINI_MODEL?.trim() || DEFAULT_MODEL,
    billingEnabled: env.GEMINI_BILLING_ENABLED === "true",
    dailyPdfLimit: positiveInt(env.AI_DAILY_PDF_LIMIT, DEFAULT_PDF_LIMIT),
    dailyChatLimit: positiveInt(env.AI_DAILY_CHAT_LIMIT, DEFAULT_CHAT_LIMIT),
  };
}
