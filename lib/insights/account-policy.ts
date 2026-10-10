// Account metrics collection policy (Etapa 4.3): the ONE place for the run
// time, the settled-data rule, the window of days, the retries and the per-tick
// budget, and the date math in the organization's time zone. Pure (the worker
// passes the clock and the random source); no server imports.
//
// Once a day, from 06:00 in the organization's time zone, the run of local
// day T does:
//  1. counts (GET /me): followers_count, follows_count, media_count as they are
//     NOW, stored on the row of T-1. They are the values observed at that
//     moment, NOT the values at 23:59 of T-1. Written only by the run of day T
//     itself (a late run never labels a later observation as T-1), and only
//     once;
//  2. insights (GET /<IG_ID>/insights, period=day, total_value) of every day
//     from T-7 to T-3 that is not settled yet — normally only T-3. Meta says
//     insights may be delayed up to 48 h; T-3 read at 06:00 of T ended 54 h
//     before. Each day is read once and marked settled: never read again,
//     never overwritten (fill-once). A day not read within the window (pauses,
//     failures) keeps null insights.
//
// The day of a row (metric_date) is the civil day in the organization's zone,
// never the server's. Its window is [00:00 of the day, 00:00 of the next day)
// in that zone, converted to UTC: 23 or 25 hours on daylight-saving days
// (never a fixed 24 h). How Meta maps that window to its own days is checked
// by the live test (tests/live/instagram-account-metrics.live.test.ts).
//
// Failures (categories of lib/publishing/adapters/instagram-insights.ts):
//  - temporary / unknown / media_unavailable: retried a few times on the same
//    day; then only THAT run ends (the pending days come back tomorrow, the
//    counts of T-1 stay null);
//  - rate_limited (Meta 4/17/32/613/80002): put off by Meta's
//    estimated_time_to_regain_access (bounded), not counted as an attempt, a
//    bounded number of times;
//  - metric_unsupported: the refused metrics are null (asked one by one);
//    every metric refused: a failure of the run (the day stays pending);
//  - insufficient_audience: those metrics are null, recorded as such;
//  - missing_permission / token_invalid: the collection of the account is
//    paused until it is reconnected.

import type { InsightsErrorCategory } from '@/lib/publishing/adapters/instagram-insights';
import { utcToZonedLocal, zonedLocalToUtc } from '@/lib/scheduler/validation';
import type { PauseReason } from './types';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Every limit of the account collection (the values marked "SQL" are mirrored in migration 0026). */
export const ACCOUNT_METRICS_POLICY = {
  /** Local time of the daily run (SQL: the first run of a new connection). */
  runTime: '06:00',
  /** Insights are read for days at least this many days old (T-3)… */
  settleDays: 3,
  /** …and at most this many (T-7): a day not read by then keeps null insights. */
  lookbackDays: 7,
  /** Accounts taken per scheduler tick. */
  claimLimit: 5,
  /** Accounts collected at the same time in a tick. */
  concurrency: 2,
  /** No new collection starts after this much time in the account phase of a tick. */
  timeBudgetMs: 30 * 1000,
  /** A row locked longer than this is taken over (SQL). */
  staleAfterMs: 5 * MINUTE,
  /** Runs of a day for temporary failures (the first + retries). */
  maxAttempts: 3,
  /** Delay after attempt n (index n - 1), ±retryJitter. */
  retryDelaysMs: [15 * MINUTE, 60 * MINUTE],
  retryJitter: 0.2,
  /** Rate limit: Meta's announced wait, bounded; this much when it announces none. */
  rateLimitDefaultMs: 60 * MINUTE,
  rateLimitMinMs: 5 * MINUTE,
  rateLimitMaxMs: 6 * HOUR,
  maxDeferrals: 4,
} as const;

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A civil date "YYYY-MM-DD" (no zone). */
export function isMetricDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

/** The civil day of an instant in a zone. */
export function localDateOf(instant: Date | string, zone: string): string {
  return utcToZonedLocal(instant, zone).slice(0, 10);
}

/** A civil date moved by whole days (calendar days, not 24 h). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** The instant a local wall-clock time of a day happens in a zone (a skipped time moves forward). */
function localInstant(date: string, time: string, zone: string): Date {
  const instant = zonedLocalToUtc(`${date}T${time}`, zone);
  if (!instant) throw new Error('Invalid metric date');
  return instant;
}

/** The window of a local day: [00:00 of the day, 00:00 of the next day) in the zone, as instants. */
export function dayWindow(date: string, zone: string): { since: Date; until: Date } {
  return { since: localInstant(date, '00:00', zone), until: localInstant(addDays(date, 1), '00:00', zone) };
}

/** When the run of a local day starts (06:00 in the zone). */
export function runAtOf(date: string, zone: string): Date {
  return localInstant(date, ACCOUNT_METRICS_POLICY.runTime, zone);
}

export type AccountRunPlan =
  /** Nothing to do before `at` (the next 06:00 that has not run). */
  | { action: 'wait'; at: Date }
  /** The run of local day `runDate` is due now. */
  | { action: 'run'; runDate: string };

/**
 * What to do now: the run of today once it is 06:00 in the zone and today has
 * not run yet; otherwise wait for the next 06:00. A day whose 06:00 was missed
 * entirely (no tick that day) is not run late: its pending insights come with
 * the next run (the window covers 5 days), its counts stay null.
 */
export function planAccountRun({ lastRunDate, timeZone }: { lastRunDate: string | null; timeZone: string }, now: Date): AccountRunPlan {
  const today = localDateOf(now, timeZone);
  const todayRun = runAtOf(today, timeZone);
  if (now.getTime() < todayRun.getTime()) return { action: 'wait', at: todayRun };
  if (lastRunDate !== null && lastRunDate >= today) return { action: 'wait', at: runAtOf(addDays(today, 1), timeZone) };
  return { action: 'run', runDate: today };
}

/** What is already stored for a day (null: no row). */
export type StoredDay = { countsCollected: boolean; settled: boolean };

/**
 * What the run of `runDate` reads: the counts for T-1 (unless that row has
 * them) and the insights of each day from T-7 to T-3 not settled yet, oldest
 * first.
 */
export function datesToCollect(runDate: string, stored: ReadonlyMap<string, StoredDay>): { countsDate: string | null; insightDates: string[] } {
  const countsDate = addDays(runDate, -1);
  const insightDates: string[] = [];
  for (let back = ACCOUNT_METRICS_POLICY.lookbackDays; back >= ACCOUNT_METRICS_POLICY.settleDays; back--) {
    const date = addDays(runDate, -back);
    if (!stored.get(date)?.settled) insightDates.push(date);
  }
  return { countsDate: stored.get(countsDate)?.countsCollected ? null : countsDate, insightDates };
}

/** The oldest day a run of `runDate` may touch (the rows the worker loads). */
export function oldestDateOf(runDate: string): string {
  return addDays(runDate, -ACCOUNT_METRICS_POLICY.lookbackDays);
}

/** The wait for a rate limit: Meta's announced time, bounded; the default when none. */
export function rateLimitDelayMs(retryAfterMs: number | undefined): number {
  const announced = typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : ACCOUNT_METRICS_POLICY.rateLimitDefaultMs;
  return Math.min(ACCOUNT_METRICS_POLICY.rateLimitMaxMs, Math.max(ACCOUNT_METRICS_POLICY.rateLimitMinMs, announced));
}

export type RunCounters = { attempts: number; deferrals: number };

export type AccountFailureDecision =
  /** Run again at `at` (the same day); counters after this failure. */
  | { action: 'retry'; at: Date; counters: RunCounters }
  /** This run ends; the next one is tomorrow at 06:00. */
  | { action: 'end_run'; counters: RunCounters }
  /** Token or permission: the account's collection waits for a reconnection. */
  | { action: 'pause'; reason: PauseReason; flagAccount: boolean };

/** What a failed run leads to. `counters`: of the run BEFORE this failure. `random` in [0, 1). */
export function decideAccountFailure({
  category,
  retryAfterMs,
  counters,
  now,
  random = Math.random,
}: {
  category: InsightsErrorCategory;
  retryAfterMs?: number;
  counters: RunCounters;
  now: Date;
  random?: () => number;
}): AccountFailureDecision {
  switch (category) {
    case 'token_invalid':
      return { action: 'pause', reason: 'token_invalid', flagAccount: true };
    case 'missing_permission':
      return { action: 'pause', reason: 'missing_permission', flagAccount: false };
    case 'rate_limited': {
      const deferrals = counters.deferrals + 1;
      if (deferrals > ACCOUNT_METRICS_POLICY.maxDeferrals) return { action: 'end_run', counters: { ...counters, deferrals } };
      return { action: 'retry', at: new Date(now.getTime() + rateLimitDelayMs(retryAfterMs)), counters: { ...counters, deferrals } };
    }
    default: {
      // temporary, unknown, media_unavailable, metric_unsupported (every metric of a call refused).
      const attempts = counters.attempts + 1;
      if (attempts >= ACCOUNT_METRICS_POLICY.maxAttempts) return { action: 'end_run', counters: { ...counters, attempts } };
      const delays = ACCOUNT_METRICS_POLICY.retryDelaysMs;
      const base = delays[Math.min(attempts, delays.length) - 1];
      const factor = 1 + (random() * 2 - 1) * ACCOUNT_METRICS_POLICY.retryJitter;
      return { action: 'retry', at: new Date(now.getTime() + Math.round(base * factor)), counters: { ...counters, attempts } };
    }
  }
}
