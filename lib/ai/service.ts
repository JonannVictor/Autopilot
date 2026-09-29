// AIService: the only entry point features use to call a model. A feature
// asks for a task conceptually —
//
//   ai.generateStructured({ task: 'brand_analysis', complexity: 'complex', schema, system, prompt, context })
//
// — and the service routes it (router.ts), calls the provider, validates the
// answer against the Zod schema, falls back to the next provider on
// recoverable failures, and records every attempt (generations.ts). Features
// never import a provider or an SDK.
//
// Pure wiring: providers and the recorder are injected (see server.ts for the
// app's instance, tests use fakes).

import type { z } from 'zod';
import { AIError, FALLBACK_CODES, type AIAttempt } from './errors';
import { estimateCostUsd, logGenerationRecorder, safeRecord, type GenerationRecorder, type TokenUsage } from './generations';
import type { ModelSpec, ModelTier, ProviderId } from './models';
import type { AIProvider, ReasoningEffort } from './providers/types';
import { planRoute, type RoutePlan, type RouteRequest, type RouterConfig } from './router';
import type { AITask, TaskComplexity } from './tasks';
import type { Json } from '@/types/database';

export type GenerationContext = {
  organizationId: string;
  /** Who asked (recorded with the generation); null for background jobs. */
  userId?: string | null;
  /** Product feature recorded in ai_generations.feature (defaults to the task). */
  feature?: string;
  /** Extra, non-sensitive details for the generation records. */
  metadata?: Record<string, Json>;
};

export type StructuredRequest<T> = {
  task: AITask;
  complexity?: TaskComplexity;
  /** Minimum model tier (quality needed); optional. */
  minTier?: ModelTier;
  schema: z.ZodType<T>;
  system: string;
  prompt: string;
  context: GenerationContext;
  maxOutputTokens?: number;
  /** Reasoning depth, sent to the models that support it. */
  effort?: ReasoningEffort;
  signal?: AbortSignal;
};

export type StructuredResult<T> = {
  output: T;
  provider: ProviderId;
  /** Model that served the answer. */
  model: string;
  requestedModel: string;
  usage: TokenUsage | null;
  costUsd: number | null;
  /** Every provider tried, in order (the last one succeeded). */
  attempts: AIAttempt[];
};

export interface AIService {
  /** Route that would serve the task now (empty candidates: no provider available). */
  plan(request: RouteRequest): RoutePlan;
  generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>>;
}

export type AIServiceOptions = Omit<RouterConfig, 'available'> & {
  providers: readonly AIProvider[];
  recorder?: GenerationRecorder;
  now?: () => number;
};

const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
}

export function createAIService({ providers, recorder = logGenerationRecorder, now = () => Date.now(), ...routing }: AIServiceOptions): AIService {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const available = new Set(byId.keys());
  const plan = (request: RouteRequest) => planRoute(request, { ...routing, available });

  async function attempt<T>(
    request: StructuredRequest<T>,
    route: RoutePlan,
    spec: ModelSpec,
    index: number,
    previous: AIAttempt[],
  ): Promise<StructuredResult<T>> {
    const provider = byId.get(spec.provider)!;
    const started = now();
    let servedModel = spec.id;
    let usage: TokenUsage | null = null;
    let errorCode: AIAttempt['code'] = null;

    try {
      const result = await provider.generateStructured({
        model: spec.id,
        system: request.system,
        prompt: request.prompt,
        schema: request.schema,
        schemaName: request.task,
        maxOutputTokens: request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        effort: spec.effort ? request.effort : undefined,
        serverSideFallback: spec.serverSideFallback,
        signal: request.signal,
      });
      servedModel = result.model;
      usage = result.usage;
      // The provider's structured output is a request, not a guarantee.
      const parsed = request.schema.safeParse(result.output);
      if (!parsed.success) throw new AIError('invalid_output', { usage, servedModel });
      return {
        output: parsed.data,
        provider: spec.provider,
        model: servedModel,
        requestedModel: spec.id,
        usage,
        costUsd: estimateCostUsd(servedModel, usage),
        attempts: [...previous, { provider: spec.provider, model: servedModel, code: null }],
      };
    } catch (error) {
      if (error instanceof AIError) {
        errorCode = error.code;
        usage = error.usage ?? usage;
        servedModel = error.servedModel ?? servedModel;
      } else {
        errorCode = isAbort(error, request.signal) ? 'aborted' : 'unexpected';
      }
      throw error;
    } finally {
      await safeRecord(recorder, {
        feature: request.context.feature ?? request.task,
        task: request.task,
        organizationId: request.context.organizationId,
        userId: request.context.userId ?? null,
        provider: spec.provider,
        model: servedModel,
        requestedModel: spec.id,
        usage,
        costUsd: estimateCostUsd(servedModel, usage),
        durationMs: Math.max(0, now() - started),
        status: errorCode ? 'error' : 'success',
        errorCode,
        metadata: {
          ...request.context.metadata,
          complexity: route.complexity,
          attempt: index + 1,
          route: route.candidates.map((candidate) => `${candidate.provider}/${candidate.id}`),
          ...(index > 0 ? { fallback_from: previous.map((item) => `${item.provider}/${item.model}:${item.code}`) } : {}),
        },
      });
    }
  }

  return {
    plan,

    async generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>> {
      const route = plan({ task: request.task, complexity: request.complexity, minTier: request.minTier });
      if (route.candidates.length === 0) {
        console.warn('[ai] no provider available', JSON.stringify({ task: request.task, complexity: route.complexity, unavailable: route.unavailable }));
        throw new AIError('no_provider_available');
      }
      console.info(
        '[ai] route',
        JSON.stringify({
          task: request.task,
          complexity: route.complexity,
          candidates: route.candidates.map((candidate) => `${candidate.provider}/${candidate.id}`),
          unavailable: route.unavailable,
        }),
      );

      const attempts: AIAttempt[] = [];
      for (const [index, spec] of route.candidates.entries()) {
        request.signal?.throwIfAborted();
        try {
          const result = await attempt(request, route, spec, index, attempts);
          console.info('[ai] served', JSON.stringify({ task: request.task, provider: result.provider, model: result.model, attempt: index + 1 }));
          return result;
        } catch (error) {
          if (!(error instanceof AIError)) throw error; // abort or bug: never masked by a fallback
          attempts.push({ provider: spec.provider, model: error.servedModel ?? spec.id, code: error.code });
          if (!FALLBACK_CODES.has(error.code)) throw error;
          const next = route.candidates[index + 1];
          if (next) {
            console.warn(
              '[ai] fallback',
              JSON.stringify({ task: request.task, from: `${spec.provider}/${spec.id}`, error: error.code, to: `${next.provider}/${next.id}` }),
            );
          }
        }
      }
      console.error('[ai] all providers failed', JSON.stringify({ task: request.task, attempts }));
      throw new AIError('all_providers_failed', { attempts });
    },
  };
}

