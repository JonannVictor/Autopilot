// Google adapter: Gemini API generateContent with JSON Schema structured
// output (responseJsonSchema), over fetch (no SDK dependency). Request shape
// follows the official AI SDK adapter (@ai-sdk/google). Not yet exercised
// against the real API: validate with GOOGLE_GENERATIVE_AI_API_KEY first.

import 'server-only';
import { AIError } from '../errors';
import type { TokenUsage } from '../generations';
import { parseJsonOutput, postJson, toJsonSchema, type FetchLike } from './http';
import type { AIProvider, ProviderRequest, ProviderResult } from './types';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const REFUSAL_FINISH_REASONS = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);

type GeneratePayload = {
  modelVersion?: string;
  promptFeedback?: { blockReason?: string } | null;
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
  } | null;
};

function toUsage(usage: GeneratePayload['usageMetadata']): TokenUsage | null {
  if (!usage) return null;
  const prompt = usage.promptTokenCount ?? 0;
  const cached = usage.cachedContentTokenCount ?? 0;
  return {
    inputTokens: Math.max(0, prompt - cached),
    // Thinking tokens are billed as output but reported separately.
    outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
  };
}

export function createGoogleProvider({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl,
}: {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): AIProvider {
  return {
    id: 'google',
    async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
      const { model, system, prompt, schema, maxOutputTokens, signal } = request;
      const payload = (await postJson('google', {
        url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
        // Header, not the ?key= query string: URLs end up in logs.
        headers: { 'x-goog-api-key': apiKey },
        body: {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            maxOutputTokens,
            responseMimeType: 'application/json',
            responseJsonSchema: toJsonSchema(schema),
          },
        },
        signal,
        fetchImpl,
      })) as GeneratePayload;

      const servedModel = payload.modelVersion ?? model;
      const usage = toUsage(payload.usageMetadata);
      const blockReason = payload.promptFeedback?.blockReason;
      if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') throw new AIError('refused', { usage, servedModel });

      const candidate = payload.candidates?.[0];
      if (!candidate) throw new AIError('invalid_output', { usage, servedModel });
      if (candidate.finishReason === 'MAX_TOKENS') throw new AIError('truncated', { usage, servedModel });
      if (candidate.finishReason && REFUSAL_FINISH_REASONS.has(candidate.finishReason)) {
        throw new AIError('refused', { usage, servedModel });
      }

      const text = (candidate.content?.parts ?? []).flatMap((part) => (!part.thought && part.text ? [part.text] : [])).join('');
      return { output: parseJsonOutput(text, usage, servedModel), model: servedModel, usage };
    },
  };
}
