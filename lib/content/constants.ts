// Content Engine constants (formats, objectives, limits, batch sizes, progress
// stages), shared by the engine (server) and the UI (client): no server
// imports here. The database repeats the outer bounds as CHECK constraints
// (migration 0015); these are equal or stricter.

import { STRATEGY_FORMATS, type StrategyFormat } from '@/lib/strategy/types';

/** The formats the Content Engine plans (content_items.type also allows "carousel"). */
export const CONTENT_FORMATS = STRATEGY_FORMATS;
export type ContentFormat = StrategyFormat;

export const CONTENT_FORMAT_LABELS: Record<ContentFormat, string> = { post: 'Post', story: 'Story', reel: 'Reel' };

/** Weekly frequency key of each format (organization_settings.posting_frequency). */
export const FORMAT_FREQUENCY_KEY = { post: 'posts', story: 'stories', reel: 'reels' } as const satisfies Record<ContentFormat, string>;

/** What a piece of content is for (content_items.objective, CHECK in migration 0015). */
export const CONTENT_OBJECTIVES = ['reach', 'engagement', 'authority', 'conversion', 'relationship'] as const;
export type ContentObjective = (typeof CONTENT_OBJECTIVES)[number];

export const OBJECTIVE_LABELS: Record<ContentObjective, string> = {
  reach: 'Alcance',
  engagement: 'Engajamento',
  authority: 'Autoridade',
  conversion: 'Conversão',
  relationship: 'Relacionamento',
};

export const CONTENT_LIMITS = {
  title: 150,
  topic: 160,
  concept: 600,
  /** Instagram's caption limit. */
  caption: 2200,
  script: 3000,
  cta: 200,
  visualBrief: 600,
  pillar: 60,
  warnings: 5,
} as const;

/**
 * Text each format needs: a feed post is its caption; a story is a sequence of
 * frames (script); a reel is a script plus its caption.
 */
export const REQUIRED_TEXT: Record<ContentFormat, readonly ('caption' | 'script')[]> = {
  post: ['caption'],
  story: ['script'],
  reel: ['script', 'caption'],
};

/** A generation plans one week of the active strategy's cycle. */
export const BATCH_DAYS = 7;

/** Slots written per model call (calls run in parallel): keeps each call well under the provider timeout. */
export const SLOTS_PER_CALL = 5;

export const HISTORY_LIMITS = {
  /** Recent items sent to the model so it knows what was already produced. */
  prompt: 40,
  /** Recent items checked for repetition after the model answers. */
  dedupe: 150,
} as const;

/** Progress of a generation shown to the user, in order. */
export const CONTENT_STAGES = ['preparing', 'writing', 'validating', 'saving'] as const;
export type ContentStage = (typeof CONTENT_STAGES)[number];
