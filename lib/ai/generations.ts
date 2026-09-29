// Measurement of AI calls (tokens, cost, duration, outcome): observability
// infrastructure, not business logic. The AI service (lib/ai/service.ts)
// records every model call — one per provider attempt — through a
// GenerationRecorder; where the record goes — a log line, the ai_generations
// table (lib/ai/generations-store.ts) — is decided by whoever wires the
// recorder, never by the feature.

import type { Json, TablesInsert } from '@/types/database';
import { findModel } from './models';

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type AiGenerationRecord = {
  /** Product feature that asked for the call (e.g. brand_extraction). */
  feature: string;
  /** AI task routed (e.g. brand_analysis): see lib/ai/tasks.ts. */
  task: string;
  organizationId: string;
  /** User who triggered the call; null for background jobs. */
  userId: string | null;
  provider: string;
  /** Model that served the response (may differ from the requested one after a fallback). */
  model: string;
  requestedModel: string;
  usage: TokenUsage | null;
  /** Estimated from the model catalog prices; null for an unpriced model. */
  costUsd: number | null;
  durationMs: number;
  status: 'success' | 'error';
  errorCode: string | null;
  /** Extra, non-sensitive details (complexity, attempt, analyzed host...). */
  metadata?: Record<string, Json>;
};

export interface GenerationRecorder {
  record(entry: AiGenerationRecord): void | Promise<void>;
}

/**
 * Estimated USD cost from the catalog (lib/ai/models.ts). Without a cache
 * price, cached tokens are charged as regular input (upper bound).
 */
export function estimateCostUsd(model: string, usage: TokenUsage | null): number | null {
  const price = findModel(model)?.price;
  if (!price || !usage) return null;
  const perToken = (usd: number) => usd / 1_000_000;
  const cost =
    usage.inputTokens * perToken(price.input) +
    usage.cacheReadTokens * perToken(price.cacheRead ?? price.input) +
    usage.cacheWriteTokens * perToken(price.cacheWrite ?? price.input) +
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
    task: entry.task,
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

/** One structured line per model call: which provider/model served which task. */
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
