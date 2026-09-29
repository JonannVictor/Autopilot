// Strategy Engine: Brand Context → AI (task "marketing_strategy") →
// validation → StrategyPlan. The model call goes through the AIService: the
// router picks the provider/model, falls back on failures and records every
// attempt in ai_generations. Nothing is persisted here (see repository.ts):
// independent of React and of the transport, like lib/brand/analysis.ts.

import type { AIService } from '@/lib/ai/service';
import type { AITask, TaskComplexity } from '@/lib/ai/tasks';
import type { BrandContext } from '@/lib/ai/types';
import { STRATEGY_PERIOD_DAYS, type StrategyStage } from './constants';
import { buildStrategyUserMessage, STRATEGY_SYSTEM_PROMPT } from './prompt';
import { strategyModelOutputSchema } from './schema';
import type { StrategyGeneration, StrategyPlan } from './types';
import { validateStrategy } from './validate';

/** Strategy is planning: complex task (quality over cost). */
export const STRATEGY_ROUTE = { task: 'marketing_strategy', complexity: 'complex' } as const satisfies {
  task: AITask;
  complexity: TaskComplexity;
};

export type GeneratedStrategy = {
  plan: StrategyPlan;
  periodStart: string;
  periodEnd: string;
  generation: StrategyGeneration;
};

const TIME_ZONE = 'America/Sao_Paulo';

/** YYYY-MM-DD in Brazil's time zone. */
export function localDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** First and last day of a strategy starting on `now` (both included). */
export function strategyPeriod(now: Date): { start: string; end: string } {
  const start = localDate(now);
  const [year, month, day] = start.split('-').map(Number);
  const end = new Date(Date.UTC(year, month - 1, day + STRATEGY_PERIOD_DAYS - 1)).toISOString().slice(0, 10);
  return { start, end };
}

export async function generateStrategy(
  context: BrandContext,
  {
    ai,
    userId = null,
    signal,
    onStage,
    now = () => new Date(),
  }: {
    ai: AIService;
    /** Who asked (recorded with the generation). */
    userId?: string | null;
    signal?: AbortSignal;
    onStage?: (stage: Extract<StrategyStage, 'planning' | 'validating'>) => void;
    now?: () => Date;
  },
): Promise<GeneratedStrategy> {
  onStage?.('planning');
  const result = await ai.generateStructured({
    ...STRATEGY_ROUTE,
    schema: strategyModelOutputSchema,
    system: STRATEGY_SYSTEM_PROMPT,
    prompt: buildStrategyUserMessage(context),
    effort: 'medium',
    maxOutputTokens: 12_000,
    context: {
      organizationId: context.organization.id,
      userId,
      feature: 'strategy_generation',
      metadata: {
        brand_completeness: context.completeness.score,
        services: context.services.length,
      },
    },
    signal,
  });

  onStage?.('validating');
  // Limits, forbidden words, known services only, percentages: never trust the model.
  const { plan, warnings } = validateStrategy(result.output, context);
  const generatedAt = now();
  const period = strategyPeriod(generatedAt);
  return {
    plan,
    periodStart: period.start,
    periodEnd: period.end,
    generation: {
      source: 'ai',
      task: STRATEGY_ROUTE.task,
      provider: result.provider,
      model: result.model,
      generatedAt: generatedAt.toISOString(),
      brandCompleteness: context.completeness.score,
      warnings,
      editedAt: null,
    },
  };
}
