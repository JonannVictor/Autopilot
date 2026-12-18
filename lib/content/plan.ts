// Content planner: decides, without any model, WHAT the next batch contains —
// how many pieces of each format, which pillar each one serves and on which
// day. The AI only writes the pieces (engine.ts). This is how the Content
// Engine follows the Strategy Engine by construction:
//  - window: the next week of the active strategy's cycle not planned yet;
//  - formats: the configured weekly frequency (organization_settings);
//  - pillars: the strategy percentages over the whole cycle — each batch
//    compensates what earlier batches of the same strategy already produced;
//  - dates: each format spread evenly over the window;
//  - hints: pillar themes and services least used in the cycle first.

import type { PostingFrequency } from '@/lib/settings/frequency';
import type { StrategyPillar } from '@/lib/strategy/types';
import { foldText } from '@/lib/strategy/validate';
import { BATCH_DAYS, CONTENT_FORMATS, FORMAT_FREQUENCY_KEY, type ContentFormat } from './constants';
import { storyFormatAt } from './story';
import type { ContentHistoryEntry, ContentSlot } from './types';

export type BatchWindow = { start: string; end: string; days: number };

// -----------------------------------------------------------------------------
// Dates (YYYY-MM-DD, calendar days: no time zone involved)
// -----------------------------------------------------------------------------

export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

const maxDate = (...dates: (string | null | undefined)[]) =>
  dates.filter((date): date is string => Boolean(date)).reduce((a, b) => (a > b ? a : b));

/**
 * Next week to plan: from today (or the strategy start, or the day after the
 * last planned piece of this strategy, whichever is later), at most 7 days and
 * never past the strategy's last day. null when the cycle is fully planned or
 * over.
 */
export function nextBatchWindow({
  today,
  periodStart,
  periodEnd,
  lastPlannedDate,
}: {
  today: string;
  periodStart: string | null;
  periodEnd: string | null;
  lastPlannedDate: string | null;
}): BatchWindow | null {
  const start = maxDate(today, periodStart, lastPlannedDate ? addDays(lastPlannedDate, 1) : null);
  let end = addDays(start, BATCH_DAYS - 1);
  if (periodEnd) {
    if (start > periodEnd) return null;
    if (end > periodEnd) end = periodEnd;
  }
  return { start, end, days: daysBetween(start, end) + 1 };
}

/** Pieces of each format in a window: the weekly frequency, prorated for a shorter last week. */
export function slotsPerFormat(frequency: PostingFrequency, days: number): Record<ContentFormat, number> {
  const scale = Math.min(days, BATCH_DAYS) / BATCH_DAYS;
  return Object.fromEntries(
    CONTENT_FORMATS.map((format) => [format, Math.round(frequency[FORMAT_FREQUENCY_KEY[format]] * scale)]),
  ) as Record<ContentFormat, number>;
}

/** Day offsets (0-based) for `count` pieces spread evenly over `days`. */
export function spreadOverDays(count: number, days: number): number[] {
  return Array.from({ length: count }, (_, i) => Math.min(days - 1, Math.floor(((i + 0.5) * days) / count)));
}

// -----------------------------------------------------------------------------
// Pillars
// -----------------------------------------------------------------------------

/** How much the format-level balance weighs against the cycle-level one. */
const FORMAT_BALANCE_WEIGHT = 0.5;

/**
 * Assigns a pillar to each slot (in order) so that, over the cycle (existing
 * pieces of this strategy + the new ones), each pillar gets about its
 * percentage — overall first, and within each format as a secondary goal (so a
 * weekly reel does not always land on the same pillar).
 */
export function assignPillars(
  formats: ContentFormat[],
  pillars: Pick<StrategyPillar, 'name' | 'percentage'>[],
  existing: { pillar: string | null; format: string }[],
): string[] {
  if (pillars.length === 0) return [];
  const names = pillars.map((pillar) => pillar.name);
  const share = pillars.map((pillar) => Math.max(0, pillar.percentage) / 100);
  const count = names.map(() => 0);
  const byFormat = new Map<string, number[]>();
  const formatCount = (format: string) => {
    if (!byFormat.has(format)) byFormat.set(format, names.map(() => 0));
    return byFormat.get(format)!;
  };

  for (const item of existing) {
    const index = item.pillar === null ? -1 : names.indexOf(item.pillar);
    if (index === -1) continue; // pillar of another strategy version or edited by hand
    count[index]++;
    formatCount(item.format)[index]++;
  }

  const counted = count.reduce((sum, value) => sum + value, 0);
  const total = counted + formats.length;
  const formatTotals = new Map<string, number>();
  for (const [format, counts] of byFormat) formatTotals.set(format, counts.reduce((sum, value) => sum + value, 0));
  for (const format of formats) formatTotals.set(format, (formatTotals.get(format) ?? 0) + 1);

  return formats.map((format) => {
    const perFormat = formatCount(format);
    const formatTotal = formatTotals.get(format) ?? 0;
    let best = 0;
    let bestScore = -Infinity;
    names.forEach((_, index) => {
      const deficit = share[index] * total - count[index];
      const formatDeficit = share[index] * formatTotal - perFormat[index];
      const score = deficit + FORMAT_BALANCE_WEIGHT * formatDeficit;
      // Ties: the bigger pillar, then the strategy order.
      if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && share[index] > share[best])) {
        best = index;
        bestScore = score;
      }
    });
    count[best]++;
    perFormat[best]++;
    return names[best];
  });
}

// -----------------------------------------------------------------------------
// Batch
// -----------------------------------------------------------------------------

/** Least used option first (ties: list order); counts the choice. */
function leastUsed(options: string[], usage: Map<string, number>): string | null {
  if (options.length === 0) return null;
  let best = options[0];
  for (const option of options) {
    if ((usage.get(foldText(option)) ?? 0) < (usage.get(foldText(best)) ?? 0)) best = option;
  }
  usage.set(foldText(best), (usage.get(foldText(best)) ?? 0) + 1);
  return best;
}

export type PlanInput = {
  window: BatchWindow;
  frequency: PostingFrequency;
  pillars: StrategyPillar[];
  /** Pieces of the active strategy already planned (the cycle so far), rejected ones excluded. */
  cycle: Pick<ContentHistoryEntry, 'pillar' | 'format' | 'suggestedTopic' | 'serviceId'>[];
  /** Active services, to turn pillar service names into hints and count their use. */
  services: { id: string; name: string }[];
};

/** The slots of the next batch, ordered by day (reels, then posts, then stories on the same day). */
export function planBatch({ window, frequency, pillars, cycle, services }: PlanInput): ContentSlot[] {
  const perFormat = slotsPerFormat(frequency, window.days);
  const order: Record<ContentFormat, number> = { reel: 0, post: 1, story: 2 };
  const dated = CONTENT_FORMATS.flatMap((format) =>
    spreadOverDays(perFormat[format], window.days).map((offset) => ({ format, plannedDate: addDays(window.start, offset) })),
  ).sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || order[a.format] - order[b.format]);

  const assigned = assignPillars(
    dated.map((slot) => slot.format),
    pillars,
    cycle,
  );

  const topicUsage = new Map<string, number>();
  const serviceUsage = new Map<string, number>();
  const serviceName = new Map(services.map((service) => [service.id, service.name]));
  const activeByKey = new Map(services.map((service) => [foldText(service.name), service.name]));
  for (const item of cycle) {
    if (item.suggestedTopic) topicUsage.set(foldText(item.suggestedTopic), (topicUsage.get(foldText(item.suggestedTopic)) ?? 0) + 1);
    const name = item.serviceId ? serviceName.get(item.serviceId) : undefined;
    if (name) serviceUsage.set(foldText(name), (serviceUsage.get(foldText(name)) ?? 0) + 1);
  }

  // Stories mix both formats, alternating in batch order: 1st story is a
  // 3-screen sequence, 2nd a single informative screen, 3rd a sequence…
  let storyPosition = 0;
  return dated.map((slot, index) => {
    const pillar = pillars.find((candidate) => candidate.name === assigned[index])!;
    const pillarServices = pillar.services.map((name) => activeByKey.get(foldText(name))).filter((name): name is string => Boolean(name));
    return {
      index: index + 1,
      format: slot.format,
      storyFormat: slot.format === 'story' ? storyFormatAt(storyPosition++) : null,
      pillar: pillar.name,
      plannedDate: slot.plannedDate,
      suggestedTopic: leastUsed(pillar.topics, topicUsage),
      suggestedService: leastUsed(pillarServices, serviceUsage),
    };
  });
}
