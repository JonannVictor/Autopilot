// Anthropic (Claude) adapter, on the official SDK. One Messages API call with
// structured output: the JSON schema comes from the request's Zod schema, and
// the answer is still validated by the AI service afterwards.

import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { AIError } from '../errors';
import type { TokenUsage } from '../generations';
import { parseJsonOutput, type FetchLike } from './http';
import { PROVIDER_TIMEOUT_MS, type AIProvider, type ProviderRequest, type ProviderResult } from './types';

const outputFormats = new WeakMap<z.ZodType, { type: 'json_schema'; schema: Record<string, unknown> }>();

function outputFormat(schema: z.ZodType) {
  let format = outputFormats.get(schema);
  if (!format) {
    format = { type: 'json_schema', schema: zodOutputFormat(schema).schema as Record<string, unknown> };
    outputFormats.set(schema, format);
  }
  return format;
}

function toUsage(usage: Anthropic.Beta.BetaUsage | null | undefined): TokenUsage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

export function createAnthropicProvider({ apiKey, fetchImpl }: { apiKey: string; fetchImpl?: FetchLike }): AIProvider {
  // One retry for transient errors (429/5xx/network) before the router falls back.
  const client = new Anthropic({ apiKey, timeout: PROVIDER_TIMEOUT_MS, maxRetries: 1, ...(fetchImpl ? { fetch: fetchImpl as typeof fetch } : {}) });

  return {
    id: 'anthropic',
    async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
      const { model, system, prompt, schema, maxOutputTokens, effort, serverSideFallback, signal } = request;
      let response: Anthropic.Beta.BetaMessage;
      try {
        response = await client.beta.messages.create(
          {
            model,
            max_tokens: maxOutputTokens,
            output_config: { ...(effort ? { effort } : {}), format: outputFormat(schema) },
            // If a safety classifier declines, the API retries on a fallback model in the same call.
            ...(serverSideFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
            system,
            messages: [{ role: 'user', content: prompt }],
          },
          { signal },
        );
      } catch (error) {
        if (error instanceof Anthropic.APIUserAbortError) throw error;
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
          throw new AIError('not_configured');
        }
        if (error instanceof Anthropic.RateLimitError) throw new AIError('rate_limited');
        if (error instanceof Anthropic.APIConnectionTimeoutError) throw new AIError('timeout');
        if (error instanceof Anthropic.APIError) {
          console.error('[ai:anthropic] provider error', error.status, error.message);
          throw new AIError('provider_error');
        }
        throw error;
      }

      const usage = toUsage(response.usage);
      if (response.stop_reason === 'refusal') throw new AIError('refused', { usage, servedModel: response.model });
      if (response.stop_reason === 'max_tokens') throw new AIError('truncated', { usage, servedModel: response.model });

      const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
      return { output: parseJsonOutput(text, usage, response.model), model: response.model, usage };
    },
  };
}
