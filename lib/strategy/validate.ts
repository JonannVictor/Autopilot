// Validation of the model's strategy: never trust the output as it comes.
//  - limits: trims, collapses whitespace and cuts every text to the app limits;
//  - forbidden words (Brand Brain): pillars and topics containing them are
//    dropped, sentences containing them are removed from longer texts;
//  - services: a pillar may only cite active services of the Brand Brain
//    (names matched ignoring case/accents); anything else is dropped;
//  - pillars: deduplicated, at most `max`; percentages normalized to integers
//    adding up to 100; fewer than `min` usable pillars is an invalid answer;
//  - formats: the shares come from the configured weekly frequency, never
//    from the model; the model only describes each format's role.

import type { BrandContext } from '@/lib/ai/types';
import { STRATEGY_LIMITS } from './constants';
import type { StrategyModelOutput } from './schema';
import { STRATEGY_FORMATS, type StrategyFrequency, type StrategyPillar, type StrategyPlan } from './types';

const L = STRATEGY_LIMITS;
const MAX_WARNINGS = 8;

export type StrategyErrorCode = 'invalid_output';

/** The model answered, but nothing usable came out of it. */
export class StrategyError extends Error {
  constructor(readonly code: StrategyErrorCode) {
    super(`strategy:${code}`);
    this.name = 'StrategyError';
  }
}

export type ValidatedStrategy = { plan: StrategyPlan; warnings: string[] };

// -----------------------------------------------------------------------------
// Text helpers
// -----------------------------------------------------------------------------

/** Lowercase, no accents: for comparisons only. */
export function foldText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').replace(/\s+/g, ' ').trim();
}

export function cleanText(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Matcher for the Brand Brain forbidden words: whole words/phrases, ignoring case and accents. */
export function forbiddenMatcher(words: string[]): (text: string) => boolean {
  const patterns = words
    .map(foldText)
    .filter(Boolean)
    .map((word) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}($|[^\\p{L}\\p{N}])`, 'u'));
  if (patterns.length === 0) return () => false;
  return (text) => {
    const folded = foldText(text);
    return patterns.some((pattern) => pattern.test(folded));
  };
}

/** Removes the sentences that contain a forbidden word; the rest of the text stays. */
function withoutForbiddenSentences(text: string, isForbidden: (text: string) => boolean): string {
  if (!isForbidden(text)) return text;
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !isForbidden(sentence))
    .join(' ')
    .trim();
}

// -----------------------------------------------------------------------------
// Numbers
// -----------------------------------------------------------------------------

/**
 * Integers proportional to `weights` that add up exactly to `total` (largest
 * remainder). All-zero weights split evenly.
 */
export function distribute(weights: number[], total = 100): number[] {
  if (weights.length === 0) return [];
  const safe = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const sum = safe.reduce((acc, weight) => acc + weight, 0);
  const base = sum > 0 ? safe : safe.map(() => 1);
  const baseSum = sum > 0 ? sum : base.length;

  const exact = base.map((weight) => (weight / baseSum) * total);
  const result = exact.map(Math.floor);
  let left = total - result.reduce((acc, value) => acc + value, 0);
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    result[index]++;
    left--;
  }
  return result;
}

/** Share of each format in the weekly volume (0 everywhere when nothing is planned). */
export function formatShares(frequency: StrategyFrequency): Record<(typeof STRATEGY_FORMATS)[number], number> {
  const volumes = [frequency.posts, frequency.stories, frequency.reels];
  const total = volumes.reduce((acc, value) => acc + value, 0);
  const shares = total > 0 ? distribute(volumes) : [0, 0, 0];
  return { post: shares[0], story: shares[1], reel: shares[2] };
}

// -----------------------------------------------------------------------------
// Validation
// -----------------------------------------------------------------------------

export function validateStrategy(output: StrategyModelOutput, context: BrandContext): ValidatedStrategy {
  const isForbidden = forbiddenMatcher(context.brand.forbiddenWords);
  const serviceByKey = new Map(context.services.map((service) => [foldText(service.name), service.name]));
  const warnings: string[] = [];
  let droppedServices = 0;
  let droppedForbidden = 0;

  const prose = (value: string, max: number) => {
    const cleaned = cleanText(value, max);
    const allowed = withoutForbiddenSentences(cleaned, isForbidden);
    if (allowed !== cleaned) droppedForbidden++;
    return allowed;
  };

  // Objective: the model's, or the Brand Brain's first objective when unusable.
  let objective = cleanText(output.objective, L.objective);
  if (!objective || isForbidden(objective)) objective = cleanText(context.brand.objectives[0] ?? '', L.objective);
  if (!objective) throw new StrategyError('invalid_output');

  const pillars: Omit<StrategyPillar, 'percentage'>[] = [];
  const weights: number[] = [];
  const seen = new Set<string>();
  for (const raw of output.pillars) {
    if (pillars.length >= L.pillars.max) break;
    const name = cleanText(raw.name, L.pillarName);
    const key = foldText(name);
    if (!name || seen.has(key)) continue;
    if (isForbidden(name)) {
      droppedForbidden++;
      continue;
    }
    seen.add(key);

    const topics: string[] = [];
    const topicKeys = new Set<string>();
    for (const rawTopic of raw.topics) {
      const topic = cleanText(rawTopic, L.topics.length);
      const topicKey = foldText(topic);
      if (!topic || topicKeys.has(topicKey)) continue;
      if (isForbidden(topic)) {
        droppedForbidden++;
        continue;
      }
      topicKeys.add(topicKey);
      topics.push(topic);
      if (topics.length >= L.topics.items) break;
    }

    const services: string[] = [];
    for (const rawService of raw.services) {
      const known = serviceByKey.get(foldText(rawService));
      if (!known) {
        if (rawService.trim()) droppedServices++;
        continue;
      }
      if (!services.includes(known) && services.length < L.pillarServices) services.push(known);
    }

    pillars.push({ name, description: prose(raw.description, L.pillarDescription), topics, services });
    // A kept pillar always gets some share (a 0% pillar would never be produced).
    weights.push(Number.isFinite(raw.percentage) && raw.percentage > 0 ? raw.percentage : 1);
  }
  if (pillars.length < L.pillars.min) throw new StrategyError('invalid_output');

  const percentages = distribute(weights);
  const frequency = { ...context.settings.postingFrequency };
  const shares = formatShares(frequency);
  const formats = Object.fromEntries(
    STRATEGY_FORMATS.map((format) => [format, { share: shares[format], purpose: prose(output.formats[format].purpose, L.formatPurpose) }]),
  ) as StrategyPlan['formats'];

  for (const raw of output.warnings) {
    const warning = cleanText(raw, L.warnings.length);
    if (warning && !isForbidden(warning) && warnings.length < L.warnings.items) warnings.push(warning);
  }
  if (droppedServices > 0) {
    warnings.push(
      droppedServices === 1
        ? 'A IA citou 1 serviço que não está no Brand Brain; ele foi removido da estratégia.'
        : `A IA citou ${droppedServices} serviços que não estão no Brand Brain; eles foram removidos da estratégia.`,
    );
  }
  if (droppedForbidden > 0) {
    warnings.push('Trechos com palavras proibidas do Brand Brain foram removidos da estratégia.');
  }

  return {
    plan: {
      objective,
      summary: prose(output.summary, L.summary),
      pillars: pillars.map((pillar, index) => ({ ...pillar, percentage: percentages[index] })),
      formats,
      frequency,
    },
    warnings: warnings.slice(0, MAX_WARNINGS),
  };
}
