// What the product asks the AI to do, independent of any provider. Features
// name a task (and may raise its complexity); the router turns that into a
// provider/model. Wired today: brand_analysis (Brand Brain), marketing_strategy
// (Strategy Engine), content_planning (Content Engine) and creative_brief
// (Creative Engine: the visual brief of an image); the other tasks declare
// where upcoming features will land. Images themselves are not text tasks:
// they go through lib/ai/image.

import type { ProviderId } from './models';

/** How demanding a task is. Drives which model tiers the router may use. */
export const TASK_COMPLEXITIES = ['simple', 'standard', 'complex', 'critical'] as const;
export type TaskComplexity = (typeof TASK_COMPLEXITIES)[number];

export type TaskDefinition = {
  complexity: TaskComplexity;
  /**
   * Provider order for this task, when it differs from the global one (e.g.
   * the prompt was tuned on one provider). Unavailable providers are skipped.
   */
  preferredProviders?: readonly ProviderId[];
};

export const AI_TASKS = {
  // simple: rewrites and small text variations
  text_rewrite: { complexity: 'simple' },
  caption_adjustment: { complexity: 'simple' },
  // standard: everyday generation and light analysis
  caption: { complexity: 'standard' },
  metrics_analysis: { complexity: 'standard' },
  content_ideas: { complexity: 'standard' },
  // Visual brief of a creative from content already written and validated.
  creative_brief: { complexity: 'standard' },
  // complex: brand understanding, strategy and planning
  // The Brand Brain prompt and its anti-hallucination rules were written and
  // tuned on Claude: Anthropic first, the others as fallback.
  brand_analysis: { complexity: 'complex', preferredProviders: ['anthropic', 'openai', 'google'] },
  marketing_strategy: { complexity: 'complex' },
  content_planning: { complexity: 'complex' },
  // critical: high-impact decisions that need the best available quality
  strategic_decision: { complexity: 'critical' },
} as const satisfies Record<string, TaskDefinition>;

export type AITask = keyof typeof AI_TASKS;

export function taskDefinition(task: AITask): TaskDefinition {
  return AI_TASKS[task];
}
