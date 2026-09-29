// Errors of the AI layer, the same for every provider. Features map these
// codes to their own user-facing messages; provider payloads, stack traces and
// secrets never go into them.

import type { TokenUsage } from './generations';
import type { ProviderId } from './models';

export type AIErrorCode =
  /** No provider with a configured API key can serve the task. */
  | 'no_provider_available'
  /** Key rejected by the provider (401/403). */
  | 'not_configured'
  | 'rate_limited'
  | 'provider_error'
  | 'timeout'
  /** The model (or a safety filter) declined to answer. */
  | 'refused'
  /** Output hit the token limit. */
  | 'truncated'
  /** The answer is not JSON matching the requested schema. */
  | 'invalid_output'
  /** Every provider in the route failed; see `attempts`. */
  | 'all_providers_failed';

export type AIAttempt = { provider: ProviderId; model: string; code: AIErrorCode | 'aborted' | 'unexpected' | null };

export class AIError extends Error {
  readonly code: AIErrorCode;
  /** Usage of a call that returned an unusable answer (still billed). */
  readonly usage: TokenUsage | null;
  readonly servedModel: string | null;
  /** Filled on `all_providers_failed`: what each provider did, in order. */
  readonly attempts: AIAttempt[];

  constructor(
    code: AIErrorCode,
    { usage = null, servedModel = null, attempts = [] }: { usage?: TokenUsage | null; servedModel?: string | null; attempts?: AIAttempt[] } = {},
  ) {
    super(`ai:${code}`);
    this.name = 'AIError';
    this.code = code;
    this.usage = usage;
    this.servedModel = servedModel;
    this.attempts = attempts;
  }
}

/**
 * Failures worth trying on the next provider: the provider is down, busy,
 * misconfigured, or returned something unusable. A refusal is not retried
 * elsewhere (it would be shopping for a model that accepts), and a truncated
 * answer is not either (it would likely repeat, at full cost).
 */
export const FALLBACK_CODES: ReadonlySet<AIErrorCode> = new Set<AIErrorCode>([
  'not_configured',
  'rate_limited',
  'provider_error',
  'timeout',
  'invalid_output',
]);
