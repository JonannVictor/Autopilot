// Measurement of AI calls (tokens, cost, duration, outcome). There is no
// ai_generations table yet: the default recorder writes one structured log
// line per call, and the GenerationRecorder interface is where a database
// recorder plugs in later without touching the callers.

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type AiGenerationRecord = {
  feature: 'brand_extraction';
  organizationId: string;
  provider: string;
  /** Model that served the response (may differ from the requested one after a fallback). */
  model: string;
  requestedModel: string;
  usage: TokenUsage | null;
  /** Estimated from the public price table; null for an unknown model. */
  costUsd: number | null;
  durationMs: number;
  status: 'success' | 'error';
  errorCode: string | null;
};

export interface GenerationRecorder {
  record(entry: AiGenerationRecord): void | Promise<void>;
}

/** USD per million tokens (input, output). Cache reads 0.1×, cache writes 1.25× input. */
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5': { input: 5, output: 25 },
  'claude-opus-4-8': { input: 5, output: 25 },
  'claude-opus-4-7': { input: 5, output: 25 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-sonnet-4-6': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

export function estimateCostUsd(model: string, usage: TokenUsage | null): number | null {
  // Served model ids may carry a suffix (e.g. a snapshot date): match by prefix.
  const key = Object.keys(PRICES).find((id) => model === id || model.startsWith(`${id}-2`));
  const price = key ? PRICES[key] : undefined;
  if (!price || !usage) return null;
  const perToken = (usd: number) => usd / 1_000_000;
  const cost =
    usage.inputTokens * perToken(price.input) +
    usage.cacheReadTokens * perToken(price.input * 0.1) +
    usage.cacheWriteTokens * perToken(price.input * 1.25) +
    usage.outputTokens * perToken(price.output);
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export const logGenerationRecorder: GenerationRecorder = {
  record(entry) {
    console.info('[ai] generation', JSON.stringify(entry));
  },
};

/** Recording must never break the feature it measures. */
export async function safeRecord(recorder: GenerationRecorder, entry: AiGenerationRecord): Promise<void> {
  try {
    await recorder.record(entry);
  } catch (error) {
    console.error('[ai] could not record generation', error);
  }
}
