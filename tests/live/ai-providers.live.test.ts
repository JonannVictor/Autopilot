// Live validation of the AI layer against the REAL provider APIs (npm run
// test:live). Minimal calls only — no bulk requests:
//  - always: each real endpoint rejects an invalid key, and the router falls
//    back A → B → C recording one attempt per provider (free: auth rejection);
//  - per configured key: one economy-tier call and one advanced-tier call
//    (effort "medium", as the Brand Brain uses) with structured output;
//  - with any key: a real fallback (invalid-key provider → real provider);
//  - with any key + TEST_BRAND_ANALYSIS_URL: the real Brand Brain analysis
//    through the router (same analyzeCompany the route calls), served by the
//    first configured provider in the task's preference order.
// With SUPABASE_SECRET_KEY, generations go to ai_generations in an "Org A
// Validação IA" organization of test user A (cleaned by the next integration
// run), and the rows are checked. Keys are never printed.

import { createClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AIError } from '@/lib/ai/errors';
import { combineRecorders, logGenerationRecorder, type AiGenerationRecord, type GenerationRecorder } from '@/lib/ai/generations';
import { createDatabaseGenerationRecorder } from '@/lib/ai/generations-store';
import type { ProviderId } from '@/lib/ai/models';
import { createConfiguredProviders, PROVIDER_API_KEY_ENV } from '@/lib/ai/providers';
import { createAnthropicProvider } from '@/lib/ai/providers/anthropic';
import { createGoogleProvider } from '@/lib/ai/providers/google';
import { createOpenAIProvider } from '@/lib/ai/providers/openai';
import type { AIProvider } from '@/lib/ai/providers/types';
import { createAIService } from '@/lib/ai/service';
import type { AITask } from '@/lib/ai/tasks';
import { analyzeCompany } from '@/lib/brand/analysis';
import { EMPTY_BRAND_PROFILE } from '@/lib/brand/repository';
import { createOrganization } from '@/lib/organization/repository';
import type { Database } from '@/types/database';
import { env, signIn, supabaseConfigured } from '../integration/helpers';

const PROVIDERS: ProviderId[] = ['anthropic', 'openai', 'google'];
const key = (provider: ProviderId) => process.env[PROVIDER_API_KEY_ENV[provider]]?.trim() ?? '';
const configured = PROVIDERS.filter((provider) => key(provider));
const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const databaseEnabled = Boolean(secretKey) && supabaseConfigured;
const ANALYSIS_SITE = process.env.TEST_BRAND_ANALYSIS_URL ?? '';

const INVALID_KEY = 'invalid-key-for-validation';
const FACTORY: Record<ProviderId, (apiKey: string) => AIProvider> = {
  anthropic: (apiKey) => createAnthropicProvider({ apiKey }),
  openai: (apiKey) => createOpenAIProvider({ apiKey }),
  google: (apiKey) => createGoogleProvider({ apiKey }),
};

/** Tiny contract exercising what the Brand Brain schema uses: strings, enum, integer, nullable, array of objects. */
const probeSchema = z.object({
  rewritten: z.string(),
  language: z.enum(['pt-BR', 'en']),
  words: z.number().int(),
  note: z.string().nullable(),
  tags: z.array(z.object({ value: z.string(), confidence: z.number() })),
});

const PROBE = {
  schema: probeSchema,
  system: 'Você reescreve textos curtos. Responda somente no formato JSON pedido.',
  prompt: 'Reescreva de forma mais cordial: "ola, seu pedido chegou". Informe o idioma, o número de palavras do texto reescrito, note = null e uma tag com confiança de 0 a 1.',
};

let organizationId = crypto.randomUUID();
let service: ReturnType<typeof createClient<Database>> | null = null;
const records: AiGenerationRecord[] = [];
const report: Record<string, unknown>[] = [];

function recorder(): GenerationRecorder {
  const capture: GenerationRecorder = { record: (entry) => void records.push(entry) };
  return service ? combineRecorders(capture, createDatabaseGenerationRecorder(service)) : combineRecorders(capture, logGenerationRecorder);
}

function summarize(label: string, entries: AiGenerationRecord[]) {
  for (const entry of entries) {
    report.push({
      label,
      task: entry.task,
      provider: entry.provider,
      model: entry.model,
      status: entry.status,
      error: entry.errorCode,
      input_tokens: entry.usage ? entry.usage.inputTokens + entry.usage.cacheReadTokens + entry.usage.cacheWriteTokens : 0,
      output_tokens: entry.usage?.outputTokens ?? 0,
      cost_usd: entry.costUsd,
      duration_ms: Math.round(entry.durationMs),
    });
  }
}

beforeAll(async () => {
  console.info('[live] providers with key:', configured.join(', ') || 'none', '| ai_generations:', databaseEnabled ? 'on' : 'off');
  if (!databaseEnabled) return;
  service = createClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const a = await signIn(env.a);
  organizationId = (await createOrganization(a.client, { name: 'Org A Validação IA' })).id;
});

describe('real provider endpoints', () => {
  it('reject an invalid key; the router falls back A → B → C and records each attempt', async () => {
    const before = records.length;
    const ai = createAIService({ providers: PROVIDERS.map((provider) => FACTORY[provider](INVALID_KEY)), recorder: recorder() });
    const error = await ai
      .generateStructured({ ...PROBE, task: 'caption', context: { organizationId, feature: 'ai_validation' } })
      .catch((e) => e);

    expect(error).toBeInstanceOf(AIError);
    expect(error.code).toBe('all_providers_failed');
    // caption = standard, cost first: google → openai → anthropic
    expect(error.attempts.map((attempt: { provider: string; code: string }) => `${attempt.provider}:${attempt.code}`)).toEqual([
      'google:not_configured',
      'openai:not_configured',
      'anthropic:not_configured',
    ]);
    const attempts = records.slice(before);
    expect(attempts.map((entry) => [entry.provider, entry.status, entry.errorCode, entry.metadata?.attempt])).toEqual([
      ['google', 'error', 'not_configured', 1],
      ['openai', 'error', 'not_configured', 2],
      ['anthropic', 'error', 'not_configured', 3],
    ]);
    expect(JSON.stringify({ error, attempts })).not.toContain(INVALID_KEY);
    summarize('invalid key → fallback chain', attempts);
  });
});

describe.each(PROVIDERS)('%s (real call)', (provider) => {
  const run = async (task: AITask, effort?: 'medium') => {
    const before = records.length;
    const ai = createAIService({ providers: [FACTORY[provider](key(provider))], recorder: recorder() });
    const result = await ai.generateStructured({
      ...PROBE,
      task,
      effort,
      maxOutputTokens: 4_000,
      context: { organizationId, feature: 'ai_validation' },
    });
    const entries = records.slice(before);
    summarize(`${provider} ${task}${effort ? ` effort=${effort}` : ''}`, entries);
    // Structured output: parsed by the adapter and validated by the service against the Zod schema.
    expect(probeSchema.safeParse(result.output).success).toBe(true);
    expect(result.provider).toBe(provider);
    expect(result.usage?.outputTokens).toBeGreaterThan(0);
    expect(result.costUsd).toBeGreaterThan(0);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ task, provider, status: 'success', errorCode: null });
    return result;
  };

  it.skipIf(!key(provider))('economy tier: minimal structured output', async () => {
    await run('text_rewrite');
  });

  it.skipIf(!key(provider))('advanced tier with the Brand Brain parameters (effort medium when supported)', async () => {
    await run('content_planning', 'medium');
  });
});

describe.skipIf(configured.length === 0)('real fallback', () => {
  it('a failing provider (invalid key) hands over to a working one; two separate records', async () => {
    const working = configured[0];
    const failing = PROVIDERS.find((provider) => provider !== working)!;
    const before = records.length;
    const ai = createAIService({
      providers: [FACTORY[failing](INVALID_KEY), FACTORY[working](key(working))],
      recorder: recorder(),
      providerOrder: [failing, working],
    });
    // marketing_strategy has no own provider preference: the global order applies.
    const result = await ai.generateStructured({ ...PROBE, task: 'marketing_strategy', maxOutputTokens: 4_000, context: { organizationId, feature: 'ai_validation' } });

    expect(result.provider).toBe(working);
    expect(result.attempts.map((attempt) => `${attempt.provider}:${attempt.code}`)).toEqual([`${failing}:not_configured`, `${working}:null`]);
    const entries = records.slice(before);
    expect(entries.map((entry) => [entry.provider, entry.status, entry.metadata?.attempt])).toEqual([
      [failing, 'error', 1],
      [working, 'success', 2],
    ]);
    expect(entries[1].metadata?.fallback_from).toEqual([expect.stringContaining(`${failing}/`)]);
    summarize('real fallback', entries);
  });
});

describe.skipIf(configured.length === 0 || !ANALYSIS_SITE)('Brand Brain (real site, real model, through the router)', () => {
  it('runs the same pipeline and records task brand_analysis', async () => {
    const before = records.length;
    const ai = createAIService({ providers: createConfiguredProviders(process.env), recorder: recorder() });
    const stages: string[] = [];
    const suggestion = await analyzeCompany(
      { website: new URL(ANALYSIS_SITE), instagram: null, notes: null },
      {
        organizationId,
        existing: { organization: { name: 'Empresa de teste', segment: null, city: null, description: null }, profile: EMPTY_BRAND_PROFILE, services: [] },
        ai,
        onStage: (stage) => stages.push(stage),
      },
    );
    expect(stages).toEqual(['preparing', 'researching', 'extracting', 'building', 'finalizing']);
    expect(suggestion.sources.website.pagesRead.length).toBeGreaterThan(0);
    // Validation ran: every service kept is backed by the site or the user.
    expect(suggestion.services.every((item) => item.source === 'website' || item.source === 'user')).toBe(true);
    const entries = records.slice(before);
    // brand_analysis prefers anthropic → openai → google (same order as PROVIDERS).
    expect(entries.at(-1)).toMatchObject({ task: 'brand_analysis', feature: 'brand_extraction', provider: configured[0], status: 'success' });
    summarize('brand brain', entries);
  });
});

describe.skipIf(!databaseEnabled)('ai_generations rows', () => {
  it('match what the service recorded (task, provider, model, status, cost, duration)', async () => {
    const { data, error } = await service!
      .from('ai_generations')
      .select('task, feature, provider, model, status, error, estimated_cost, duration_ms, input_tokens, output_tokens, metadata')
      .eq('organization_id', organizationId)
      .order('created_at');
    expect(error).toBeNull();
    expect(data).toHaveLength(records.length);
    for (const [index, row] of (data ?? []).entries()) {
      const entry = records[index];
      expect(row).toMatchObject({
        task: entry.task,
        feature: entry.feature,
        provider: entry.provider,
        model: entry.model,
        status: entry.status,
        error: entry.errorCode,
        estimated_cost: entry.costUsd,
        duration_ms: Math.round(entry.durationMs),
      });
    }
  });
});

describe('report', () => {
  it('prints every generation (no keys)', () => {
    console.table(report);
    const total = report.reduce((sum, row) => sum + (typeof row.cost_usd === 'number' ? row.cost_usd : 0), 0);
    console.info(`[live] ${report.length} generations, estimated total USD ${total.toFixed(6)}`);
  });
});
