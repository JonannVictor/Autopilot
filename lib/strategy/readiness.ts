// Is the Brand Brain filled enough for a strategy? Without knowing what the
// company does and for whom, a model can only produce a generic (or invented)
// strategy, so generation is refused until those exist. Other gaps only lower
// the quality: they are reported, not blocking.

import type { BrandContext, BrandContextGap } from '@/lib/ai/types';

export type StrategyReadiness = {
  ready: boolean;
  /** Blocking gaps: fill these before generating. */
  missing: BrandContextGap[];
  /** Non-blocking gaps that make the strategy better when filled. */
  recommended: BrandContextGap[];
};

const RECOMMENDED: BrandContextGap[] = ['objectives', 'services', 'toneOfVoice', 'differentials'];

export function strategyReadiness(context: BrandContext): StrategyReadiness {
  const missing: BrandContextGap[] = [];
  // What the company does: the description or, failing that, the brand context.
  if (!context.organization.description && !context.brand.context) missing.push('description');
  // For whom: the audience or, failing that, the persona.
  if (!context.brand.audience && !context.brand.persona) missing.push('audience');

  const gaps = new Set(context.completeness.missing);
  return { ready: missing.length === 0, missing, recommended: RECOMMENDED.filter((gap) => gaps.has(gap)) };
}
