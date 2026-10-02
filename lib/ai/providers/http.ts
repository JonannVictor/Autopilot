// Shared plumbing for the adapters that call a provider's REST API with fetch
// (OpenAI, Google): timeout, error mapping and JSON Schema conversion. No SDK
// dependency for them; Anthropic keeps its official SDK (anthropic.ts).

import 'server-only';
import { z } from 'zod';
import { AIError } from '../errors';
import type { TokenUsage } from '../generations';
import type { ProviderId } from '../models';
import { PROVIDER_TIMEOUT_MS } from './types';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Zod → JSON Schema (object properties all required, no extra keys, null as a type). */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = { ...(z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>) };
  delete jsonSchema.$schema;
  return jsonSchema;
}

/**
 * POSTs JSON and returns the parsed body. Maps failures to AIError; a caller
 * abort is rethrown as is, a timeout becomes `timeout`. Logs only the status
 * and the provider's error code — never headers (the key) or the prompt.
 */
export async function postJson(
  provider: ProviderId,
  {
    url,
    headers,
    body,
    signal,
    fetchImpl = fetch,
    timeoutMs = PROVIDER_TIMEOUT_MS,
  }: { url: string; headers: Record<string, string>; body: unknown; signal?: AbortSignal; fetchImpl?: FetchLike; timeoutMs?: number },
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: combined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeout.aborted) throw new AIError('timeout');
    console.error(`[ai:${provider}] network error`, error instanceof Error ? error.name : 'unknown');
    throw new AIError('provider_error');
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // Non-JSON body: handled by the status checks below.
  }

  if (!response.ok) {
    const code = providerErrorCode(payload);
    console.error(`[ai:${provider}] HTTP ${response.status}`, code ?? '');
    if (response.status === 401 || response.status === 403 || code === 'API_KEY_INVALID') throw new AIError('not_configured');
    if (response.status === 429) throw new AIError('rate_limited');
    // OpenAI safety system (text and image requests): a refusal, not an outage.
    if (code && REFUSAL_CODES.has(code)) throw new AIError('refused');
    if (response.status === 408 || response.status === 504) throw new AIError('timeout');
    throw new AIError('provider_error');
  }
  return payload;
}

const REFUSAL_CODES = new Set(['moderation_blocked', 'content_policy_violation']);

/** Provider error code/status from an error body, if any (OpenAI and Google shapes). */
function providerErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const error = (payload as { error?: { code?: unknown; status?: unknown; type?: unknown; details?: unknown } }).error;
  if (!error) return null;
  // Google reports an invalid key as 400 INVALID_ARGUMENT with reason API_KEY_INVALID.
  if (Array.isArray(error.details)) {
    const reason = error.details.find((detail) => detail && typeof detail === 'object' && 'reason' in detail) as { reason?: unknown } | undefined;
    if (typeof reason?.reason === 'string') return reason.reason;
  }
  for (const value of [error.code, error.status, error.type]) {
    if (typeof value === 'string' || typeof value === 'number') return String(value).slice(0, 80);
  }
  return null;
}

export function parseJsonOutput(text: string, usage: TokenUsage | null, servedModel: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new AIError('invalid_output', { usage, servedModel });
  }
}
