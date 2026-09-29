// The contract every provider adapter implements. The AI service only talks to
// this interface: adding a provider means one adapter file plus catalog
// entries, with no change to the router, the service or any feature.

import type { z } from 'zod';
import type { TokenUsage } from '../generations';
import type { ProviderId } from '../models';

export type ReasoningEffort = 'low' | 'medium' | 'high';

export type ProviderRequest = {
  /** Exact model id for this provider. */
  model: string;
  system: string;
  prompt: string;
  /** Structured output contract; each adapter converts it to its API's format. */
  schema: z.ZodType;
  /** Short identifier of the output format (some APIs require a name). */
  schemaName: string;
  maxOutputTokens: number;
  /** Sent only when the model supports it (catalog `effort`). */
  effort?: ReasoningEffort;
  /** Anthropic only: server-side refusal fallback on supported models. */
  serverSideFallback?: boolean;
  signal?: AbortSignal;
};

export type ProviderResult = {
  /** Parsed JSON as returned by the model. Unvalidated: the service validates it. */
  output: unknown;
  /** Model that actually served the response. */
  model: string;
  usage: TokenUsage | null;
};

/**
 * Adapters throw AIError (lib/ai/errors.ts) for provider failures and let a
 * caller abort (AbortSignal) propagate untouched. The API key is captured in a
 * closure: never exposed as a property, logged or returned.
 */
export interface AIProvider {
  readonly id: ProviderId;
  generateStructured(request: ProviderRequest): Promise<ProviderResult>;
}

/** Per attempt: a slow provider must leave time for the fallbacks. */
export const PROVIDER_TIMEOUT_MS = 90_000;
