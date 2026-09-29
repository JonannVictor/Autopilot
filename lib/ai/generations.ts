// Measurement of AI calls (tokens, cost, duration, outcome): observability
// infrastructure, not business logic. Features (Brand Brain, later Strategy
// and Content) only call a GenerationRecorder; where the record goes — a log
// line, the ai_generations table (lib/ai/generations-store.ts) — is decided
// by the caller that wires the recorder, never by the feature.

import type { Json, TablesInsert } from '@/types/database';

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type AiGenerationRecord = {
  feature: 'brand_extraction';
  organizationId: string;
  /** User who triggered the call; null for background jobs. */
  userId: string | null;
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
  /** Extra, non-sensitive details (e.g. the analyzed host, pages read). */
  metadata?: Record<string, Json>;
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

/**
 * ai_generations row. input_tokens is the total input (uncached + cache read +
 * cache write); the breakdown and the requested model go in metadata.
 */
export function toGenerationRow(entry: AiGenerationRecord): TablesInsert<'ai_generations'> {
  const usage = entry.usage;
  return {
    organization_id: entry.organizationId,
    user_id: entry.userId,
    feature: entry.feature,
    provider: entry.provider,
    model: entry.model,
    input_tokens: usage ? usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens : 0,
    output_tokens: usage?.outputTokens ?? 0,
    estimated_cost: entry.costUsd,
    duration_ms: Math.max(0, Math.round(entry.durationMs)),
    status: entry.status,
    error: entry.status === 'error' ? (entry.errorCode ?? 'unknown').slice(0, 200) : null,
    metadata: {
      ...entry.metadata,
      requested_model: entry.requestedModel,
      uncached_input_tokens: usage?.inputTokens ?? 0,
      cache_read_tokens: usage?.cacheReadTokens ?? 0,
      cache_write_tokens: usage?.cacheWriteTokens ?? 0,
    },
  };
}

/** Sends every record to each recorder; one failing does not stop the others. */
export function combineRecorders(...recorders: GenerationRecorder[]): GenerationRecorder {
  return {
    async record(entry) {
      const results = await Promise.allSettled(recorders.map(async (recorder) => recorder.record(entry)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    },
  };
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
