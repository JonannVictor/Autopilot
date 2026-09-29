// OpenAI adapter: Responses API (POST /v1/responses) with strict JSON Schema
// structured output, over fetch (no SDK dependency). Request shape follows
// the official AI SDK adapter (@ai-sdk/openai). Not yet exercised against the
// real API: validate with OPENAI_API_KEY before relying on it in production.

import 'server-only';
import { AIError } from '../errors';
import type { TokenUsage } from '../generations';
import { parseJsonOutput, postJson, toJsonSchema, type FetchLike } from './http';
import type { AIProvider, ProviderRequest, ProviderResult } from './types';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

type ResponsesPayload = {
  model?: string;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: { type?: string; content?: { type?: string; text?: string }[] }[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } | null } | null;
};

function toUsage(usage: ResponsesPayload['usage']): TokenUsage | null {
  if (!usage) return null;
  const input = usage.input_tokens ?? 0;
  const cached = usage.input_tokens_details?.cached_tokens ?? 0;
  // output_tokens already includes the (billed) reasoning tokens.
  return { inputTokens: Math.max(0, input - cached), outputTokens: usage.output_tokens ?? 0, cacheReadTokens: cached, cacheWriteTokens: 0 };
}

export function createOpenAIProvider({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl,
}: {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): AIProvider {
  return {
    id: 'openai',
    async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
      const { model, system, prompt, schema, schemaName, maxOutputTokens, effort, signal } = request;
      const payload = (await postJson('openai', {
        url: `${baseUrl}/responses`,
        headers: { authorization: `Bearer ${apiKey}` },
        body: {
          model,
          instructions: system,
          input: prompt,
          max_output_tokens: maxOutputTokens,
          text: { format: { type: 'json_schema', name: schemaName, strict: true, schema: toJsonSchema(schema) } },
          ...(effort ? { reasoning: { effort } } : {}),
          // Nothing about the company is kept on OpenAI's side.
          store: false,
        },
        signal,
        fetchImpl,
      })) as ResponsesPayload;

      const servedModel = payload.model ?? model;
      const usage = toUsage(payload.usage);
      if (payload.status === 'incomplete') {
        const reason = payload.incomplete_details?.reason;
        throw new AIError(reason === 'content_filter' ? 'refused' : 'truncated', { usage, servedModel });
      }

      const content = (payload.output ?? []).filter((item) => item.type === 'message').flatMap((item) => item.content ?? []);
      if (content.some((part) => part.type === 'refusal')) throw new AIError('refused', { usage, servedModel });
      const text = content.flatMap((part) => (part.type === 'output_text' && part.text ? [part.text] : [])).join('');
      return { output: parseJsonOutput(text, usage, servedModel), model: servedModel, usage };
    },
  };
}
