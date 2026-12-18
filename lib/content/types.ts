// Content Engine types, in the same layers as the strategy:
//  - persisted row: content_items (types/database.ts);
//  - domain: ContentItem (camelCase, jsonb parsed);
//  - ContentSlot: what the planner decided (format, pillar, day) before the AI
//    writes anything; ContentDraft: one validated piece, ready to be saved.
// No server imports: the /content UI uses these types too.

import type { ContentStatus, ContentType } from '@/types/domain';
import type { ContentFormat, ContentObjective } from './constants';
import type { StoryFormat } from './story';

/** One planned piece: decided by code (lib/content/plan.ts), filled by the AI. */
export type ContentSlot = {
  /** 1-based position in the batch; the model answers per slot. */
  index: number;
  format: ContentFormat;
  /** Stories only: 3-screen sequence or single informative screen (alternating, plan.ts). */
  storyFormat: StoryFormat | null;
  pillar: string;
  /** YYYY-MM-DD */
  plannedDate: string;
  /** A theme of the pillar (strategy topics), least used in the cycle first. Only a hint. */
  suggestedTopic: string | null;
  /** An active service the pillar promotes, least used first. Only a hint. */
  suggestedService: string | null;
};

/** One validated piece of content, ready to be saved as a draft. */
export type ContentDraft = {
  slot: number;
  format: ContentFormat;
  /** Stories only: the slot's story format, recorded so regeneration keeps it. */
  storyFormat: StoryFormat | null;
  pillar: string;
  plannedDate: string;
  topic: string;
  objective: ContentObjective;
  /** Active service of the Brand Brain, or null. */
  serviceId: string | null;
  concept: string;
  title: string;
  caption: string | null;
  script: string | null;
  cta: string | null;
  visualBrief: string | null;
  contentHash: string;
  suggestedTopic: string | null;
  /** What validation removed or changed in this piece. */
  warnings: string[];
};

/** How a piece was produced (content_items.generation_meta). */
export type ContentGeneration = {
  source: 'ai';
  task: string;
  provider: string;
  model: string;
  generatedAt: string;
  /** Items generated together share it. */
  batchId: string;
  slot: number;
  /** Stories only: sequence or single informative screen; null in older drafts. */
  storyFormat: StoryFormat | null;
  suggestedTopic: string | null;
  warnings: string[];
  /** Set when someone edits the draft. */
  editedAt: string | null;
  /** Set when the draft was rewritten by "Regenerar". */
  regeneratedAt: string | null;
};

export type ContentItem = {
  id: string;
  strategyId: string | null;
  format: ContentType;
  pillar: string | null;
  topic: string | null;
  objective: ContentObjective | null;
  serviceId: string | null;
  concept: string | null;
  title: string;
  caption: string | null;
  script: string | null;
  cta: string | null;
  visualBrief: string | null;
  status: ContentStatus;
  plannedDate: string | null;
  generation: ContentGeneration | null;
  /** Stamped by the database at approval (0007); null outside approved states. */
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** What the model and the repetition check know about content already produced. */
export type ContentHistoryEntry = {
  id: string;
  format: ContentType;
  pillar: string | null;
  topic: string | null;
  title: string;
  status: ContentStatus;
  plannedDate: string | null;
  strategyId: string | null;
  serviceId: string | null;
  suggestedTopic: string | null;
  contentHash: string | null;
};

/** What a user can change in a draft. The format is fixed (regenerate instead). */
export type ContentDraftEdit = {
  title: string;
  topic: string;
  concept: string;
  objective: ContentObjective;
  pillar: string;
  serviceId: string | null;
  plannedDate: string | null;
  caption: string | null;
  script: string | null;
  cta: string | null;
  visualBrief: string | null;
};
