// Claude implementation of BrandExtractionModel (server only: uses the secret
// ANTHROPIC_API_KEY). One Messages API call with structured output: the JSON
// schema comes from modelOutputSchema, and the response is still validated by
// the extraction service afterwards.

import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { TokenUsage } from '@/lib/ai/generations';
import { ExtractionError, type BrandExtractionModel, type ExtractionModelResult } from './model';
import { modelOutputSchema } from './schema';

export const DEFAULT_EXTRACTION_MODEL = 'claude-opus-5';

const OUTPUT_FORMAT = { type: 'json_schema' as const, schema: zodOutputFormat(modelOutputSchema).schema };

function toUsage(usage: Anthropic.Beta.BetaUsage | null | undefined): TokenUsage | null {
  if (!usage) return null;
  return {
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

/**
 * Returns null when no API key is configured (the feature then reports that
 * AI analysis is unavailable instead of failing obscurely).
 */
export function createAnthropicExtractionModel(
  { apiKey = process.env.ANTHROPIC_API_KEY, model = process.env.BRAND_ANALYSIS_MODEL || DEFAULT_EXTRACTION_MODEL } = {},
): BrandExtractionModel | null {
  if (!apiKey) return null;
  // 90 s per attempt, one retry for transient errors (429/5xx/network).
  const client = new Anthropic({ apiKey, timeout: 90_000, maxRetries: 1 });

  return {
    provider: 'anthropic',
    model,
    async extract({ system, user, signal }): Promise<ExtractionModelResult> {
      let response: Anthropic.Beta.BetaMessage;
      try {
        response = await client.beta.messages.create(
          {
            model,
            max_tokens: 16_000,
            // Structured extraction from a bounded text: medium effort keeps latency and cost down.
            output_config: { effort: 'medium', format: OUTPUT_FORMAT },
            // If a safety classifier declines, the API retries on a fallback model in the same call.
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            system,
            messages: [{ role: 'user', content: user }],
          },
          { signal },
        );
      } catch (error) {
        if (error instanceof Anthropic.APIUserAbortError) throw error;
        if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
          throw new ExtractionError('not_configured');
        }
        if (error instanceof Anthropic.RateLimitError) throw new ExtractionError('rate_limited');
        if (error instanceof Anthropic.APIError) {
          console.error('[brand-extraction] provider error', error.status, error.message);
          throw new ExtractionError('provider_error');
        }
        throw error;
      }

      const usage = toUsage(response.usage);
      if (response.stop_reason === 'refusal') throw new ExtractionError('refused', usage, response.model);
      if (response.stop_reason === 'max_tokens') throw new ExtractionError('truncated', usage, response.model);

      const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
      let output: unknown;
      try {
        output = JSON.parse(text);
      } catch {
        throw new ExtractionError('invalid_output', usage, response.model);
      }
      return { output, model: response.model, usage };
    },
  };
}
