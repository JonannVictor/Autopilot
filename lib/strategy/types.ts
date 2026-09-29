// Strategy types, in the same layers as the Brand Brain:
//  - persisted row: content_strategies (types/database.ts), jsonb columns;
//  - domain: ContentStrategy (camelCase, jsonb parsed);
//  - StrategyPlan: the strategy content itself — what the engine produces,
//    what the user edits and what the Content Engine will consume.
// No server imports: the edit form (client) uses these types too.

import type { StrategyStatus } from '@/types/domain';

export const STRATEGY_FORMATS = ['post', 'story', 'reel'] as const;
export type StrategyFormat = (typeof STRATEGY_FORMATS)[number];

export type StrategyPillar = {
  name: string;
  /** What the pillar covers and why it serves the objective. */
  description: string;
  /** Share of the content (all pillars add up to 100). */
  percentage: number;
  /** Example topics (ideas, not ready posts). */
  topics: string[];
  /** Names of active services this pillar promotes. */
  services: string[];
};

/** Weekly volume, copied from organization_settings when the strategy is created. */
export type StrategyFrequency = { posts: number; stories: number; reels: number };

export type StrategyFormatPlan = {
  /** Share of the weekly volume (derived from the frequency). */
  share: number;
  /** Role of the format in this strategy. */
  purpose: string;
};

export type StrategyPlan = {
  objective: string;
  /** Positioning and reasoning behind the strategy. */
  summary: string;
  pillars: StrategyPillar[];
  formats: Record<StrategyFormat, StrategyFormatPlan>;
  frequency: StrategyFrequency;
};

/**
 * What the owner/admin can change in a draft. The frequency (and so the format
 * shares) comes from the settings, never from this form.
 */
export type StrategyDraftEdit = Omit<StrategyPlan, 'frequency' | 'formats'> & {
  formatPurposes: Record<StrategyFormat, string>;
};

/** How a strategy was produced (content_strategies.generation_meta). */
export type StrategyGeneration = {
  source: 'ai';
  task: string;
  provider: string;
  model: string;
  generatedAt: string;
  /** Brand Brain completeness when it was generated (0–100). */
  brandCompleteness: number;
  /** Notes for the owner (gaps in the Brand Brain, removed items…). */
  warnings: string[];
  /** Set once someone edits the generated draft. */
  editedAt: string | null;
};

export type ContentStrategy = StrategyPlan & {
  id: string;
  version: number;
  status: StrategyStatus;
  periodStart: string | null;
  periodEnd: string | null;
  generation: StrategyGeneration | null;
  createdAt: string;
  updatedAt: string;
};
