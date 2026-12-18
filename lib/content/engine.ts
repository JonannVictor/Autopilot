// Content Engine: Brand Context + active strategy + weekly frequency + history
// → planner (plan.ts: which formats, pillars and days) → AI (task
// "content_planning", structured output + Zod) → validation (validate.ts) →
// drafts. Model calls go through the AIService: the router picks the
// provider/model, falls back on failures and records every attempt in
// ai_generations. Nothing is persisted here (see repository.ts), like the
// Strategy Engine.

import { randomUUID } from 'node:crypto';
import type { AIService } from '@/lib/ai/service';
import type { AITask, TaskComplexity } from '@/lib/ai/tasks';
import type { BrandContext } from '@/lib/ai/types';
import { localDate } from '@/lib/strategy/engine';
import type { ContentStrategy } from '@/lib/strategy/types';
import { HISTORY_LIMITS, SLOTS_PER_CALL, type ContentStage } from './constants';
import { nextBatchWindow, planBatch, type BatchWindow } from './plan';
import { buildContentUserMessage, CONTENT_SYSTEM_PROMPT } from './prompt';
import { contentModelOutputSchema, type ContentModelPiece } from './schema';
import type { StoryFormat } from './story';
import type { ContentDraft, ContentHistoryEntry, ContentSlot } from './types';
import { ContentError, validateContentBatch } from './validate';

/** Writing on-brand copy under strict factual rules: complex task, low reasoning effort. */
export const CONTENT_ROUTE = { task: 'content_planning', complexity: 'complex' } as const satisfies {
  task: AITask;
  complexity: TaskComplexity;
};

/** Output budget per call (SLOTS_PER_CALL pieces). */
const MAX_OUTPUT_TOKENS = 12_000;

export type ContentInputs = {
  context: BrandContext;
  strategy: ContentStrategy;
  /** The organization's content, newest first (any strategy, any status). */
  history: ContentHistoryEntry[];
  /** Names of inactive services (never promoted). */
  inactiveServices: string[];
};

export type WrittenDraft = ContentDraft & { provider: string; model: string };

export type WrittenContent = {
  drafts: WrittenDraft[];
  warnings: string[];
  generatedAt: string;
  batchId: string;
};

type EngineOptions = {
  ai: AIService;
  userId?: string | null;
  signal?: AbortSignal;
  onStage?: (stage: Extract<ContentStage, 'writing' | 'validating'>) => void;
  now?: () => Date;
};

// -----------------------------------------------------------------------------
// Planning (no model)
// -----------------------------------------------------------------------------

/** Pieces of the active strategy's cycle so far (rejected ones do not count). */
export function cycleItems(history: ContentHistoryEntry[], strategyId: string) {
  return history.filter((item) => item.strategyId === strategyId && item.status !== 'rejected');
}

export type BatchPlan = { window: BatchWindow; slots: ContentSlot[] };

/**
 * The next batch of the active strategy, or null when its cycle is fully
 * planned (or over). Cheap: the route calls it before spending anything.
 */
export function planNextBatch({ context, strategy, history }: Omit<ContentInputs, 'inactiveServices'>, now: Date): BatchPlan | null {
  const cycle = cycleItems(history, strategy.id);
  const lastPlannedDate = cycle.reduce<string | null>(
    (last, item) => (item.plannedDate && (!last || item.plannedDate > last) ? item.plannedDate : last),
    null,
  );
  const window = nextBatchWindow({ today: localDate(now), periodStart: strategy.periodStart, periodEnd: strategy.periodEnd, lastPlannedDate });
  if (!window) return null;
  const slots = planBatch({
    window,
    frequency: context.settings.postingFrequency,
    pillars: strategy.pillars,
    cycle,
    services: context.services,
  });
  return slots.length > 0 ? { window, slots } : null;
}

// -----------------------------------------------------------------------------
// Writing (model)
// -----------------------------------------------------------------------------

/** Splits the slots into consecutive groups of at most `size`, as even as possible. */
export function chunkSlots<T>(items: T[], size = SLOTS_PER_CALL): T[][] {
  if (items.length === 0) return [];
  const groups = Math.ceil(items.length / size);
  const base = Math.floor(items.length / groups);
  let extra = items.length % groups;
  const result: T[][] = [];
  let start = 0;
  for (let i = 0; i < groups; i++) {
    const length = base + (extra-- > 0 ? 1 : 0);
    result.push(items.slice(start, start + length));
    start += length;
  }
  return result;
}

function isAbort(error: unknown, signal?: AbortSignal) {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
}

/**
 * Writes the given slots with the AI and validates the answer. Slots are
 * written in parallel groups (each call stays short); validation runs over the
 * whole batch, so pieces repeating each other across groups are caught too.
 * Throws when nothing usable came back.
 */
export async function writeContent(
  inputs: ContentInputs & { slots: ContentSlot[]; replacing?: { title: string; topic: string | null } | null },
  { ai, userId = null, signal, onStage, now = () => new Date() }: EngineOptions,
): Promise<WrittenContent> {
  const { context, strategy, history, slots } = inputs;
  onStage?.('writing');

  const groups = chunkSlots(slots);
  const settled = await Promise.allSettled(
    groups.map((group) =>
      ai.generateStructured({
        ...CONTENT_ROUTE,
        schema: contentModelOutputSchema,
        system: CONTENT_SYSTEM_PROMPT,
        prompt: buildContentUserMessage({
          context,
          strategy,
          history: history.slice(0, HISTORY_LIMITS.prompt),
          slots: group,
          replacing: inputs.replacing,
        }),
        effort: 'low',
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        context: {
          organizationId: context.organization.id,
          userId,
          feature: inputs.replacing ? 'content_regeneration' : 'content_generation',
          metadata: { strategy_version: strategy.version, slots: group.length, brand_completeness: context.completeness.score },
        },
        signal,
      }),
    ),
  );

  const failures = settled.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  const abort = failures.find((failure) => isAbort(failure.reason, signal));
  if (abort) throw abort.reason;
  if (failures.length === settled.length) throw failures[0].reason;

  onStage?.('validating');
  const pieces: ContentModelPiece[] = [];
  const servedBy = new Map<number, { provider: string; model: string }>();
  settled.forEach((result, index) => {
    if (result.status !== 'fulfilled') return;
    const slotIndexes = new Set(groups[index].map((slot) => slot.index));
    // A group may only fill its own slots.
    for (const piece of result.value.output.items) {
      if (!slotIndexes.has(Math.round(piece.slot))) continue;
      pieces.push(piece);
      servedBy.set(Math.round(piece.slot), { provider: result.value.provider, model: result.value.model });
    }
  });

  const validated = validateContentBatch(pieces, {
    slots,
    context,
    inactiveServices: inputs.inactiveServices,
    history: history.slice(0, HISTORY_LIMITS.dedupe),
  });
  if (validated.drafts.length === 0) throw new ContentError('invalid_output');

  const warnings = [...validated.warnings];
  const failedSlots = failures.length > 0 ? groups.filter((_, index) => settled[index].status === 'rejected').flat().length : 0;
  if (failedSlots > 0) {
    warnings.unshift(
      failedSlots === 1
        ? '1 conteúdo não pôde ser escrito pela IA agora e ficou de fora.'
        : `${failedSlots} conteúdos não puderam ser escritos pela IA agora e ficaram de fora.`,
    );
  }

  return {
    drafts: validated.drafts.map((draft) => ({ ...draft, ...servedBy.get(draft.slot)! })),
    warnings,
    generatedAt: now().toISOString(),
    batchId: randomUUID(),
  };
}

/**
 * One draft rewritten for the same slot (format, pillar, day); it must differ
 * from the current version. A story keeps its slot's story format (sequence
 * or single informative screen), so the week's mix survives regeneration.
 */
export async function regenerateContentDraft(
  inputs: ContentInputs & {
    item: ContentHistoryEntry & { format: ContentSlot['format']; storyFormat: StoryFormat | null; pillar: string; serviceName: string | null };
  },
  options: EngineOptions,
): Promise<WrittenDraft> {
  const { item } = inputs;
  const slot: ContentSlot = {
    index: 1,
    format: item.format,
    storyFormat: item.format === 'story' ? (item.storyFormat ?? 'sequence') : null,
    pillar: item.pillar,
    plannedDate: item.plannedDate ?? localDate((options.now ?? (() => new Date()))()),
    suggestedTopic: item.suggestedTopic,
    suggestedService: item.serviceName,
  };
  // The current version counts as history: a near-identical rewrite is refused.
  const history = [item, ...inputs.history.filter((entry) => entry.id !== item.id)];
  const written = await writeContent({ ...inputs, history, slots: [slot], replacing: { title: item.title, topic: item.topic } }, options);
  return written.drafts[0];
}
