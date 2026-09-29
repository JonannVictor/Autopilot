// AI layer: router policy, provider availability, fallback, generation
// records, secrets, the provider adapters (fake fetch — no network, no key)
// and the Brand Brain going through the router.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AIError } from '@/lib/ai/errors';
import { estimateCostUsd, toGenerationRow, type AiGenerationRecord } from '@/lib/ai/generations';
import { findModel, MODEL_CATALOG } from '@/lib/ai/models';
import { createAnthropicProvider } from '@/lib/ai/providers/anthropic';
import { createGoogleProvider } from '@/lib/ai/providers/google';
import { createConfiguredProviders, PROVIDER_API_KEY_ENV } from '@/lib/ai/providers';
import { createOpenAIProvider } from '@/lib/ai/providers/openai';
import type { AIProvider, ProviderRequest } from '@/lib/ai/providers/types';
import { parseProviderOrder, planRoute } from '@/lib/ai/router';
import { createAIService } from '@/lib/ai/service';
import { AI_TASKS } from '@/lib/ai/tasks';
import { extractBrandSuggestion } from '@/lib/brand/extraction/service';
import { EMPTY_BRAND_PROFILE } from '@/lib/brand/repository';
import type { CompanyResearch } from '@/lib/research/company-research';
import type { ProviderId } from '@/lib/ai/models';

const ALL = new Set<ProviderId>(['anthropic', 'openai', 'google']);
const route = (plan: ReturnType<typeof planRoute>) => plan.candidates.map((model) => `${model.provider}/${model.id}`);

const schema = z.object({ title: z.string(), score: z.number().nullable() });
const VALID = { title: 'ok', score: 1 };
const USAGE = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

type Behavior = unknown | Error | ((request: ProviderRequest) => unknown);

/** Provider that answers `behavior` (value, thrown error or function of the request). */
function fakeProvider(id: ProviderId, behavior: Behavior = VALID) {
  return {
    id,
    generateStructured: vi.fn(async (request: ProviderRequest) => {
      const value = typeof behavior === 'function' ? (behavior as (r: ProviderRequest) => unknown)(request) : behavior;
      if (value instanceof Error) throw value;
      return { output: value, model: request.model, usage: USAGE };
    }),
  } satisfies AIProvider;
}

function service(providers: AIProvider[], records: AiGenerationRecord[] = []) {
  return createAIService({ providers, recorder: { record: (entry) => void records.push(entry) }, now: () => 0 });
}

const request = { task: 'caption', schema, system: 'sys', prompt: 'p', context: { organizationId: 'org-1', userId: 'user-1' } } as const;

afterEach(() => vi.restoreAllMocks());

// -----------------------------------------------------------------------------
// Router
// -----------------------------------------------------------------------------

describe('AI Router', () => {
  it('selects an available provider (primary first, one model per provider)', () => {
    expect(route(planRoute({ task: 'brand_analysis' }, { available: ALL }))).toEqual([
      'anthropic/claude-opus-5',
      'openai/gpt-6-sol',
      'google/gemini-3.1-pro-preview',
    ]);
    expect(route(planRoute({ task: 'brand_analysis' }, { available: new Set(['openai']) }))).toEqual(['openai/gpt-6-sol']);
  });

  it('ignores providers without an API key', () => {
    const providers = createConfiguredProviders({ ANTHROPIC_API_KEY: '', OPENAI_API_KEY: 'sk-test', GOOGLE_GENERATIVE_AI_API_KEY: '   ' });
    expect(providers.map((provider) => provider.id)).toEqual(['openai']);
    expect(createConfiguredProviders({})).toEqual([]);

    const plan = createAIService({ providers }).plan({ task: 'brand_analysis' });
    expect(route(plan)).toEqual(['openai/gpt-6-sol']);
    expect(plan.unavailable).toEqual(['anthropic', 'google']);
  });

  it('task complexity drives the tier and the cost/quality trade-off', () => {
    const first = (complexity?: 'simple' | 'standard' | 'complex' | 'critical') =>
      route(planRoute({ task: 'caption', complexity }, { available: ALL }));
    // simple/standard: cheapest adequate model first
    expect(first('simple')).toEqual(['openai/gpt-6-luna', 'google/gemini-3.5-flash-lite', 'anthropic/claude-haiku-4-5']);
    expect(first('standard')).toEqual(['google/gemini-3.8-flash', 'openai/gpt-5.4-mini', 'anthropic/claude-sonnet-5']);
    expect(first()).toEqual(first('standard')); // caption's default complexity
    // complex/critical: quality first, provider preference order
    expect(first('complex')).toEqual(['anthropic/claude-opus-5', 'openai/gpt-6-sol', 'google/gemini-3.1-pro-preview']);
    expect(first('critical')).toEqual(['anthropic/claude-fable-5-1', 'openai/gpt-6-astra', 'google/gemini-3.1-pro-preview']);
    // a request may raise the complexity of a task…
    expect(route(planRoute({ task: 'text_rewrite', complexity: 'critical' }, { available: ALL }))[0]).toBe('anthropic/claude-fable-5-1');
    // …or the minimum quality (never lower it)
    expect(route(planRoute({ task: 'text_rewrite', minTier: 'standard' }, { available: ALL }))[0]).toBe('google/gemini-3.8-flash');
  });

  it('every task has a complexity and every tier has models', () => {
    for (const [task, definition] of Object.entries(AI_TASKS)) {
      expect(['simple', 'standard', 'complex', 'critical'], task).toContain(definition.complexity);
      expect(planRoute({ task: task as keyof typeof AI_TASKS }, { available: ALL }).candidates.length, task).toBe(3);
    }
  });

  it('honors the global provider order, pins and the attempt limit', () => {
    expect(parseProviderOrder(' Google, openai ,nope,google')).toEqual(['google', 'openai']);
    expect(parseProviderOrder('')).toBeUndefined();
    const ordered = planRoute({ task: 'marketing_strategy' }, { available: ALL, providerOrder: ['google', 'openai'] });
    expect(route(ordered)).toEqual(['google/gemini-3.1-pro-preview', 'openai/gpt-6-sol', 'anthropic/claude-opus-5']);
    // brand_analysis keeps its own preference (prompt tuned on Claude)
    expect(route(planRoute({ task: 'brand_analysis' }, { available: ALL, providerOrder: ['google'] }))[0]).toBe('anthropic/claude-opus-5');

    const pinned = planRoute({ task: 'brand_analysis' }, { available: ALL, pins: { brand_analysis: 'claude-opus-5-5' } });
    expect(route(pinned)).toEqual(['anthropic/claude-opus-5-5', 'openai/gpt-6-sol', 'google/gemini-3.1-pro-preview']);
    const unknownPin = planRoute({ task: 'brand_analysis' }, { available: ALL, pins: { brand_analysis: 'modelo-inventado' } });
    expect(route(unknownPin)[0]).toBe('anthropic/claude-opus-5');

    expect(planRoute({ task: 'brand_analysis' }, { available: ALL, maxAttempts: 2 }).candidates).toHaveLength(2);
  });
});

// -----------------------------------------------------------------------------
// AIService: fallback, controlled errors, records
// -----------------------------------------------------------------------------

describe('AIService fallback', () => {
  it('falls back to the next provider on a recoverable failure (A → B → C)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const records: AiGenerationRecord[] = [];
    const google = fakeProvider('google', new AIError('rate_limited'));
    const openai = fakeProvider('openai', { nope: true }); // answers, but not the schema
    const anthropic = fakeProvider('anthropic');
    const result = await service([anthropic, openai, google], records).generateStructured(request);

    // caption (standard, cost first): google → openai → anthropic
    expect(result).toMatchObject({ output: VALID, provider: 'anthropic', model: 'claude-sonnet-5' });
    expect(result.attempts).toEqual([
      { provider: 'google', model: 'gemini-3.8-flash', code: 'rate_limited' },
      { provider: 'openai', model: 'gpt-5.4-mini', code: 'invalid_output' },
      { provider: 'anthropic', model: 'claude-sonnet-5', code: null },
    ]);
    expect(records.map((r) => [r.provider, r.model, r.status, r.errorCode])).toEqual([
      ['google', 'gemini-3.8-flash', 'error', 'rate_limited'],
      ['openai', 'gpt-5.4-mini', 'error', 'invalid_output'],
      ['anthropic', 'claude-sonnet-5', 'success', null],
    ]);
    expect(records[2].metadata).toMatchObject({
      attempt: 3,
      complexity: 'standard',
      fallback_from: ['google/gemini-3.8-flash:rate_limited', 'openai/gpt-5.4-mini:invalid_output'],
    });
  });

  it('does not fall back on a refusal, a truncated answer or a user abort', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    for (const error of [new AIError('refused'), new AIError('truncated')]) {
      const next = fakeProvider('openai');
      await expect(service([fakeProvider('google', error), next]).generateStructured(request)).rejects.toBe(error);
      expect(next.generateStructured).not.toHaveBeenCalled();
    }

    const controller = new AbortController();
    const abort = new DOMException('Aborted', 'AbortError');
    const records: AiGenerationRecord[] = [];
    const next = fakeProvider('openai');
    const aborting = fakeProvider('google', () => {
      controller.abort();
      return abort;
    });
    await expect(service([aborting, next], records).generateStructured({ ...request, signal: controller.signal })).rejects.toBe(abort);
    expect(next.generateStructured).not.toHaveBeenCalled();
    expect(records.map((r) => r.errorCode)).toEqual(['aborted']);
  });

  it('no available provider: controlled error, nothing called or recorded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const records: AiGenerationRecord[] = [];
    const error = await service([], records).generateStructured(request).catch((e) => e);
    expect(error).toBeInstanceOf(AIError);
    expect(error.code).toBe('no_provider_available');
    expect(records).toEqual([]);
  });

  it('every provider failing: controlled error listing each attempt', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const records: AiGenerationRecord[] = [];
    const error = await service(
      [
        fakeProvider('anthropic', new AIError('provider_error')),
        fakeProvider('openai', new AIError('not_configured')),
        fakeProvider('google', new AIError('timeout')),
      ],
      records,
    )
      .generateStructured({ ...request, task: 'brand_analysis' })
      .catch((e) => e);
    expect(error).toMatchObject({ code: 'all_providers_failed', message: 'ai:all_providers_failed' });
    expect(error.attempts.map((a: { provider: string; code: string }) => `${a.provider}:${a.code}`)).toEqual([
      'anthropic:provider_error',
      'openai:not_configured',
      'google:timeout',
    ]);
    expect(records).toHaveLength(3);
  });

  it('a bug in a provider is not hidden by a fallback', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const bug = new TypeError('boom');
    const next = fakeProvider('openai');
    await expect(service([fakeProvider('google', bug), next]).generateStructured(request)).rejects.toBe(bug);
    expect(next.generateStructured).not.toHaveBeenCalled();
  });
});

describe('generation records', () => {
  it('record the task, provider and model that served, with tokens and cost', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const records: AiGenerationRecord[] = [];
    const openai = fakeProvider('openai', () => VALID);
    openai.generateStructured.mockImplementationOnce(async (r: ProviderRequest) => ({ output: VALID, model: `${r.model}-2026-09-22`, usage: USAGE }));
    const result = await service([openai], records).generateStructured({
      ...request,
      task: 'brand_analysis',
      context: { organizationId: 'org-1', userId: 'user-1', feature: 'brand_extraction', metadata: { website_host: 'x.com.br' } },
    });

    expect(result).toMatchObject({ provider: 'openai', model: 'gpt-6-sol-2026-09-22', requestedModel: 'gpt-6-sol', costUsd: 2 });
    const row = toGenerationRow(records[0]);
    expect(row).toMatchObject({
      organization_id: 'org-1',
      user_id: 'user-1',
      feature: 'brand_extraction',
      task: 'brand_analysis',
      provider: 'openai',
      model: 'gpt-6-sol-2026-09-22',
      input_tokens: 1_000_000,
      estimated_cost: 2,
      status: 'success',
      error: null,
      metadata: { website_host: 'x.com.br', requested_model: 'gpt-6-sol', complexity: 'complex', attempt: 1 },
    });
    expect(row.metadata).toMatchObject({ route: ['openai/gpt-6-sol'] });
  });

  it('prices every routable model and leaves unknown models unpriced', () => {
    for (const model of MODEL_CATALOG) expect(model.price, model.id).not.toBeNull();
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 };
    expect(estimateCostUsd('gemini-3.8-flash', usage)).toBe(0.75 + 3.75 + 0.075);
    expect(estimateCostUsd('claude-opus-5-5', usage)).toBe(4 + 20 + 0.2);
    expect(estimateCostUsd('gpt-inventado', usage)).toBeNull();
    expect(findModel('claude-opus-5-20260724')?.id).toBe('claude-opus-5');
  });
});

// -----------------------------------------------------------------------------
// Secrets
// -----------------------------------------------------------------------------

const ROOT = process.cwd();

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(ROOT, dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(relative(ROOT, path));
    return /\.(ts|tsx)$/.test(name) ? [relative(ROOT, path).replace(/\\/g, '/')] : [];
  });
}

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const KEY_NAMES = Object.values(PROVIDER_API_KEY_ENV);

describe('secrets never reach the client', () => {
  it('modules that read API keys or call providers are server-only', () => {
    const serverOnly = [...sourceFiles('lib/ai/providers').filter((path) => !path.endsWith('/types.ts')), 'lib/ai/server.ts'];
    expect(serverOnly.length).toBeGreaterThanOrEqual(6);
    for (const path of serverOnly) expect(read(path), path).toMatch(/^import 'server-only';$/m);
  });

  it('client components import no AI server module and name no API key', () => {
    const client = ['app', 'components', 'lib'].flatMap(sourceFiles).filter((path) => /^['"]use client['"]/m.test(read(path)));
    expect(client.length).toBeGreaterThan(0);
    for (const path of client) {
      const code = read(path);
      expect(code, path).not.toMatch(/@\/lib\/ai\/(server|providers|service)|@anthropic-ai\/sdk/);
      for (const name of KEY_NAMES) expect(code, path).not.toContain(name);
    }
  });

  it('no API key is exposed with the NEXT_PUBLIC_ prefix', () => {
    const files = [...['app', 'components', 'lib', 'types'].flatMap(sourceFiles), '.env.example', 'next.config.ts'];
    for (const path of files) {
      for (const name of KEY_NAMES) expect(read(path), path).not.toContain(`NEXT_PUBLIC_${name}`);
    }
  });

  it('keys stay out of provider objects, errors, records and logs', async () => {
    const secret = 'sk-SEGREDO-NAO-PODE-VAZAR';
    const logs: string[] = [];
    for (const method of ['info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(' ')));
    }
    const rejecting = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'invalid_api_key', message: 'bad key' } }), { status: 401 }));
    const providers = [createOpenAIProvider({ apiKey: secret, fetchImpl: rejecting }), createGoogleProvider({ apiKey: secret, fetchImpl: rejecting })];
    for (const provider of providers) {
      expect(JSON.stringify(provider)).not.toContain(secret);
      expect(Object.values(provider)).not.toContain(secret);
    }
    const records: AiGenerationRecord[] = [];
    const error = await service(providers, records).generateStructured(request).catch((e) => e);
    expect(error.code).toBe('all_providers_failed');
    expect(error.attempts.map((a: { code: string }) => a.code)).toEqual(['not_configured', 'not_configured']);

    const everything = JSON.stringify({ error, message: error.message, records, rows: records.map(toGenerationRow), logs });
    expect(everything).not.toContain(secret);
    expect(logs.length).toBeGreaterThan(0);
  });
});

// -----------------------------------------------------------------------------
// Provider adapters (fake fetch: request shape, parsing, error mapping)
// -----------------------------------------------------------------------------

const baseRequest: ProviderRequest = {
  model: 'm',
  system: 'Você é um assistente.',
  prompt: 'Dados da empresa',
  schema,
  schemaName: 'brand_analysis',
  maxOutputTokens: 16_000,
};

function jsonFetch(body: unknown, status = 200) {
  return vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

const sent = (fetchMock: ReturnType<typeof jsonFetch>) => {
  const [url, init] = fetchMock.mock.calls[0];
  return { url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) };
};

describe('OpenAI adapter (Responses API)', () => {
  const ok = {
    model: 'gpt-6-sol-2026-09-22',
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(VALID) }] },
    ],
    usage: { input_tokens: 1000, output_tokens: 300, input_tokens_details: { cached_tokens: 200 } },
  };

  it('sends a strict JSON Schema request with the key only in the header', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = jsonFetch(ok);
    const result = await createOpenAIProvider({ apiKey: 'sk-x', fetchImpl: fetchMock }).generateStructured({
      ...baseRequest,
      model: 'gpt-6-sol',
      effort: 'medium',
    });
    const { url, headers, body } = sent(fetchMock);
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(headers.get('authorization')).toBe('Bearer sk-x');
    expect(body).toMatchObject({
      model: 'gpt-6-sol',
      instructions: baseRequest.system,
      input: baseRequest.prompt,
      max_output_tokens: 16_000,
      reasoning: { effort: 'medium' },
      store: false,
      text: { format: { type: 'json_schema', name: 'brand_analysis', strict: true } },
    });
    expect(body.text.format.schema).toMatchObject({ type: 'object', additionalProperties: false, required: ['title', 'score'] });
    expect(body.text.format.schema.$schema).toBeUndefined();
    expect(result).toEqual({
      output: VALID,
      model: 'gpt-6-sol-2026-09-22',
      usage: { inputTokens: 800, outputTokens: 300, cacheReadTokens: 200, cacheWriteTokens: 0 },
    });
  });

  it('maps incomplete, refused, invalid JSON and HTTP errors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const call = (body: unknown, status = 200) => createOpenAIProvider({ apiKey: 'k', fetchImpl: jsonFetch(body, status) }).generateStructured(baseRequest);
    await expect(call({ ...ok, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } })).rejects.toMatchObject({ code: 'truncated' });
    await expect(call({ ...ok, status: 'incomplete', incomplete_details: { reason: 'content_filter' } })).rejects.toMatchObject({ code: 'refused' });
    await expect(call({ ...ok, output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'não' }] }] })).rejects.toMatchObject({ code: 'refused' });
    await expect(call({ ...ok, output: [{ type: 'message', content: [{ type: 'output_text', text: '{quebrado' }] }] })).rejects.toMatchObject({
      code: 'invalid_output',
      usage: { inputTokens: 800 },
    });
    await expect(call({ error: { code: 'invalid_api_key' } }, 401)).rejects.toMatchObject({ code: 'not_configured' });
    await expect(call({ error: { code: 'rate_limit_exceeded' } }, 429)).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(call({ error: { type: 'server_error' } }, 500)).rejects.toMatchObject({ code: 'provider_error' });
    await expect(
      createOpenAIProvider({ apiKey: 'k', fetchImpl: vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) }).generateStructured(baseRequest),
    ).rejects.toMatchObject({ code: 'provider_error' });
  });
});

describe('Google adapter (Gemini API)', () => {
  const ok = {
    modelVersion: 'gemini-3.1-pro-preview',
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'pensando…', thought: true }, { text: JSON.stringify(VALID) }] } }],
    usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200, thoughtsTokenCount: 100, cachedContentTokenCount: 400 },
  };

  it('sends responseJsonSchema with the key in a header (never in the URL)', async () => {
    const fetchMock = jsonFetch(ok);
    const result = await createGoogleProvider({ apiKey: 'g-key', fetchImpl: fetchMock }).generateStructured({
      ...baseRequest,
      model: 'gemini-3.1-pro-preview',
    });
    const { url, headers, body } = sent(fetchMock);
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent');
    expect(url).not.toContain('g-key');
    expect(headers.get('x-goog-api-key')).toBe('g-key');
    expect(body).toMatchObject({
      systemInstruction: { parts: [{ text: baseRequest.system }] },
      contents: [{ role: 'user', parts: [{ text: baseRequest.prompt }] }],
      generationConfig: { maxOutputTokens: 16_000, responseMimeType: 'application/json' },
    });
    expect(body.generationConfig.responseJsonSchema).toMatchObject({ type: 'object', required: ['title', 'score'] });
    expect(result).toEqual({
      output: VALID,
      model: 'gemini-3.1-pro-preview',
      usage: { inputTokens: 600, outputTokens: 300, cacheReadTokens: 400, cacheWriteTokens: 0 },
    });
  });

  it('maps truncation, safety blocks and an invalid key', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const call = (body: unknown, status = 200) => createGoogleProvider({ apiKey: 'k', fetchImpl: jsonFetch(body, status) }).generateStructured(baseRequest);
    await expect(call({ ...ok, candidates: [{ ...ok.candidates[0], finishReason: 'MAX_TOKENS' }] })).rejects.toMatchObject({ code: 'truncated' });
    await expect(call({ ...ok, candidates: [{ ...ok.candidates[0], finishReason: 'SAFETY' }] })).rejects.toMatchObject({ code: 'refused' });
    await expect(call({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } })).rejects.toMatchObject({ code: 'refused' });
    await expect(call({ candidates: [] })).rejects.toMatchObject({ code: 'invalid_output' });
    await expect(
      call({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, 400),
    ).rejects.toMatchObject({ code: 'not_configured' });
    await expect(call({ error: { status: 'RESOURCE_EXHAUSTED' } }, 429)).rejects.toMatchObject({ code: 'rate_limited' });
  });
});

describe('Anthropic adapter (official SDK)', () => {
  const message = (overrides: object = {}) => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5',
    content: [{ type: 'text', text: JSON.stringify(VALID) }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 900, output_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
    ...overrides,
  });

  it('keeps structured output, effort and the server-side fallback where supported', async () => {
    const fetchMock = jsonFetch(message());
    const provider = createAnthropicProvider({ apiKey: 'sk-ant-x', fetchImpl: fetchMock });
    const result = await provider.generateStructured({ ...baseRequest, model: 'claude-opus-5', effort: 'medium', serverSideFallback: true });
    const { url, headers, body } = sent(fetchMock);
    expect(url).toContain('/v1/messages');
    expect(headers.get('x-api-key')).toBe('sk-ant-x');
    expect(headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(body).toMatchObject({
      model: 'claude-opus-5',
      max_tokens: 16_000,
      fallbacks: 'default',
      system: baseRequest.system,
      messages: [{ role: 'user', content: baseRequest.prompt }],
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
    });
    expect(result).toEqual({
      output: VALID,
      model: 'claude-opus-5',
      usage: { inputTokens: 900, outputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0 },
    });

    // Haiku: no effort, no server-side fallback (the catalog says so).
    const plain = jsonFetch(message({ model: 'claude-haiku-4-5' }));
    await createAnthropicProvider({ apiKey: 'k', fetchImpl: plain }).generateStructured({ ...baseRequest, model: 'claude-haiku-4-5' });
    const haiku = sent(plain);
    expect(haiku.body.output_config.effort).toBeUndefined();
    expect(haiku.body.fallbacks).toBeUndefined();
    expect(haiku.headers.get('anthropic-beta') ?? '').not.toContain('server-side-fallback');
  });

  it('maps refusal, truncation and an invalid key', async () => {
    const call = (body: unknown, status = 200) =>
      createAnthropicProvider({ apiKey: 'k', fetchImpl: jsonFetch(body, status) }).generateStructured({ ...baseRequest, model: 'claude-opus-5' });
    await expect(call(message({ stop_reason: 'refusal' }))).rejects.toMatchObject({ code: 'refused', usage: { inputTokens: 900 } });
    await expect(call(message({ stop_reason: 'max_tokens' }))).rejects.toMatchObject({ code: 'truncated' });
    await expect(call({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 401)).rejects.toMatchObject({
      code: 'not_configured',
    });
  });
});

// -----------------------------------------------------------------------------
// Brand Brain through the router
// -----------------------------------------------------------------------------

describe('Brand Brain uses the AI Router', () => {
  const research: CompanyResearch = {
    website: {
      requestedUrl: 'https://bemviver.com.br/',
      finalUrl: 'https://bemviver.com.br/',
      pages: [],
      failures: [],
    },
    visual: { themeColor: null, cssColors: [], logoCandidates: [] },
    instagram: null,
    userNotes: 'Clínica Bem Viver, estética em Recife.',
  };

  const emptyOutput = {
    company: { name: { value: null, source: 'inferred', confidence: 0, evidence: null }, segment: { value: null, source: 'inferred', confidence: 0, evidence: null }, city: { value: null, source: 'inferred', confidence: 0, evidence: null }, description: { value: null, source: 'inferred', confidence: 0, evidence: null } },
    brand: {
      toneOfVoice: { value: null, source: 'inferred', confidence: 0, evidence: null },
      audience: { value: null, source: 'inferred', confidence: 0, evidence: null },
      context: { value: null, source: 'inferred', confidence: 0, evidence: null },
      persona: { name: { value: null, source: 'inferred', confidence: 0, evidence: null }, description: { value: null, source: 'inferred', confidence: 0, evidence: null }, pains: [], desires: [] },
      objectives: [],
      differentials: [],
      forbiddenWords: [],
    },
    services: [],
    warnings: [],
  };

  it('asks for brand_analysis (complex) and runs on whatever provider the router picks', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const records: AiGenerationRecord[] = [];
    const google = fakeProvider('google', emptyOutput);
    const openai = fakeProvider('openai', new AIError('provider_error'));
    const suggestion = await extractBrandSuggestion(research, {
      ai: service([openai, google], records),
      existing: { organization: { name: 'Bem Viver', segment: null, city: null, description: null }, profile: EMPTY_BRAND_PROFILE, services: [] },
      organizationId: 'org-1',
    });

    // No Anthropic key here: OpenAI (advanced) first, then Google — the Brand Brain never chose.
    expect(openai.generateStructured.mock.calls[0][0]).toMatchObject({ model: 'gpt-6-sol', schemaName: 'brand_analysis', effort: 'medium', maxOutputTokens: 16_000 });
    expect(google.generateStructured.mock.calls[0][0]).toMatchObject({ model: 'gemini-3.1-pro-preview' });
    expect(google.generateStructured.mock.calls[0][0].prompt).toContain('<website_content>');
    expect(records.map((r) => [r.task, r.feature, r.provider, r.status])).toEqual([
      ['brand_analysis', 'brand_extraction', 'openai', 'error'],
      ['brand_analysis', 'brand_extraction', 'google', 'success'],
    ]);
    // Same validation as before: the saved name is kept, nothing invented.
    expect(suggestion.company.name).toMatchObject({ value: 'Bem Viver', source: 'existing' });
    expect(suggestion.services).toEqual([]);
  });

  it('Brand Brain code imports no provider or SDK', () => {
    const files = [...sourceFiles('lib/brand'), ...sourceFiles('app/api/brand'), ...sourceFiles('app/(app)/brand')];
    expect(files.length).toBeGreaterThan(5);
    for (const path of files) {
      expect(read(path), path).not.toMatch(/@anthropic-ai\/sdk|@\/lib\/ai\/providers|openai|generativelanguage/i);
    }
  });
});
