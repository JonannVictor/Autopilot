// The account metrics phase of a scheduler tick (Etapa 4.3), the last one:
// publishing never waits for it, and it has its own budget (claimLimit
// accounts, `concurrency` at a time, no new collection after timeBudgetMs).
// For each claimed account:
//  1. plan (lib/insights/account-policy.ts) in the organization's time zone:
//     before 06:00 or today already ran → wait (no call);
//  2. the account must still be readable (connected, not expired, the same
//     Instagram account, the insights permission) — otherwise its collection
//     is paused, without a call;
//  3. GET /me for the counts of T-1 (unless that row has them), then for each
//     day T-7…T-3 not settled: one call with the confirmed total_value metrics
//     (one by one if the platform refuses one) and one call for the
//     follows_and_unfollows breakdown;
//  4. the state and the day rows are written together, only while this claim
//     holds the lock (record_account_metric_run). What was read before a
//     failure is kept (fill-once: never read again).
// Framework-agnostic: every dependency is injected (tests use fakes). Never
// logs a token, a URL, a header or a platform message: ids, categories and
// numbers.

import { ACCOUNT_FOLLOWS_BREAKDOWN, accountTotalMetrics, INSIGHTS_CATALOG } from '@/lib/publishing/adapters/instagram-catalog';
import { InsightsReadError, type AccountCounts, type InsightsErrorCategory, type InsightValue } from '@/lib/publishing/adapters/instagram-insights';
import { errorSummary, type PlatformErrorDetail } from '@/lib/publishing/errors';
import type { SecretToken, SocialAccount } from '@/lib/publishing/types';
import { resolveTimeZone } from '@/lib/scheduler/validation';
import {
  ACCOUNT_METRICS_POLICY,
  addDays,
  datesToCollect,
  dayWindow,
  decideAccountFailure,
  oldestDateOf,
  planAccountRun,
  runAtOf,
} from './account-policy';
import type {
  AccountCountsPart,
  AccountInsightColumn,
  AccountInsightsPart,
  AccountMetricSnapshot,
  AccountMetricsCollection,
  AccountRunState,
  AccountSnapshotWrite,
  MetricBreakdowns,
  UnavailableReason,
} from './account-types';
import { accountProblem, readWithFallback, type MetricsLogEntry } from './collector';
import { hashOf } from './hash';
import type { PauseReason } from './types';

/** What the account collector needs from the platform adapter (the Instagram adapter has it). */
export type AccountInsightsReader = {
  accountInsights(token: SecretToken, accountId: string, metrics: readonly string[], range: { since: Date; until: Date }, options?: { breakdown?: string }): Promise<InsightValue[]>;
  accountCounts(token: SecretToken): Promise<AccountCounts>;
};

export function accountReaderOf(adapter: unknown): AccountInsightsReader | null {
  const candidate = adapter as Partial<AccountInsightsReader> | null;
  return typeof candidate?.accountInsights === 'function' && typeof candidate.accountCounts === 'function' ? (adapter as AccountInsightsReader) : null;
}

export type AccountMetricsDeps = {
  reader: AccountInsightsReader;
  claim(): Promise<AccountMetricsCollection[]>;
  /** The organization's IANA time zone (missing or unknown: the default). */
  loadTimeZone(row: AccountMetricsCollection): Promise<string | null>;
  loadAccount(row: AccountMetricsCollection): Promise<SocialAccount | null>;
  /** The decrypted token of the account; throws when it cannot be read. */
  loadToken(account: SocialAccount): Promise<SecretToken>;
  /** Stored day rows of the account between two local days (inclusive). */
  loadDays(row: AccountMetricsCollection, from: string, to: string): Promise<AccountMetricSnapshot[]>;
  record(row: AccountMetricsCollection, state: AccountRunState, snapshots: AccountSnapshotWrite[]): Promise<boolean>;
  release(row: AccountMetricsCollection): Promise<void>;
  /** The token stopped working: the account asks for a new connection (like publishing does). */
  flagAccount(account: SocialAccount): Promise<void>;
  log(event: 'account_metrics', entry: MetricsLogEntry): void;
  now(): Date;
  random(): number;
};

export type AccountCollectionResult = 'collected' | 'waiting' | 'retry_scheduled' | 'run_ended' | 'paused' | 'released' | 'lock_lost' | 'error';

export type AccountCollectionOutcome = { result: AccountCollectionResult; category?: InsightsErrorCategory };

type DayInsights = Omit<AccountInsightsPart, 'collectedAt'>;

/**
 * The settled insights of one day: the confirmed total_value metrics (null +
 * reason when missing) and the raw follows_and_unfollows breakdown. follows /
 * unfollows are derived from it only when the catalog marks its meaning as
 * confirmed; otherwise they are null (never an invented total).
 */
export async function readDay(
  reader: AccountInsightsReader,
  token: SecretToken,
  accountId: string,
  window: { since: Date; until: Date },
  { followsSemantics = ACCOUNT_FOLLOWS_BREAKDOWN.semantics }: { followsSemantics?: 'confirmed' | 'unverified' } = {},
): Promise<{ part: DayInsights; calls: number }> {
  const totals = accountTotalMetrics();
  const unavailable: Record<string, UnavailableReason> = {};
  let calls = 0;
  let values: Record<string, number | null>;
  try {
    const read = await readWithFallback((metrics) => reader.accountInsights(token, accountId, metrics, window), totals);
    calls += read.calls;
    values = read.values;
    for (const metric of read.unsupported) unavailable[metric] = 'metric_unsupported';
  } catch (error) {
    if (!(error instanceof InsightsReadError) || error.category !== 'insufficient_audience') throw error;
    calls += 1;
    values = Object.fromEntries(totals.map((metric) => [metric, null]));
    for (const metric of totals) unavailable[metric] = 'insufficient_audience';
  }
  for (const metric of totals) if (values[metric] === null && !unavailable[metric]) unavailable[metric] = 'not_returned';

  const follows = ACCOUNT_FOLLOWS_BREAKDOWN;
  const breakdowns: MetricBreakdowns = {};
  try {
    calls += 1;
    const answer = await reader.accountInsights(token, accountId, [follows.metric], window, { breakdown: follows.breakdown });
    const entry = answer.find((item) => item.name === follows.metric);
    if (entry) breakdowns[follows.metric] = { [follows.breakdown]: { ...(entry.breakdown ?? {}) } };
    else unavailable[follows.metric] = 'not_returned';
  } catch (error) {
    if (!(error instanceof InsightsReadError) || (error.category !== 'metric_unsupported' && error.category !== 'insufficient_audience')) throw error;
    unavailable[follows.metric] = error.category;
  }
  const keys = breakdowns[follows.metric]?.[follows.breakdown];
  const derive = (key: string) => (followsSemantics === 'confirmed' && keys && typeof keys[key] === 'number' ? keys[key] : null);

  const columns = { ...values, follows: derive(follows.keys.follows), unfollows: derive(follows.keys.unfollows) } as Record<AccountInsightColumn, number | null>;
  return { part: { since: window.since.toISOString(), until: window.until.toISOString(), values: columns, breakdowns, unavailable }, calls };
}

/** The fingerprint of a day row: its numbers and breakdowns (not its times). */
export function accountValuesHash(counts: AccountCountsPart | null, insights: Pick<AccountInsightsPart, 'values' | 'breakdowns' | 'unavailable'> | null): string {
  return hashOf({
    followers_count: counts?.followersCount ?? null,
    follows_count: counts?.followsCount ?? null,
    media_count: counts?.mediaCount ?? null,
    ...(insights?.values ?? {}),
    breakdowns: insights?.breakdowns ?? {},
    unavailable_metrics: insights?.unavailable ?? {},
  });
}

type Parts = Map<string, { counts?: AccountCountsPart; insights?: AccountInsightsPart }>;

/** The day rows to write: each new part, merged with what is stored for the hash. */
export function buildWrites(parts: Parts, stored: ReadonlyMap<string, AccountMetricSnapshot>, timeZone: string, now: Date): AccountSnapshotWrite[] {
  return [...parts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([metricDate, part]) => {
      const existing = stored.get(metricDate);
      const counts = part.counts ?? existing?.counts ?? null;
      const insights = part.insights ?? existing?.insights ?? null;
      return {
        metricDate,
        timeZone: existing?.timeZone ?? timeZone,
        collectedAt: existing?.collectedAt ?? now.toISOString(),
        apiVersion: INSIGHTS_CATALOG.apiVersion,
        catalogVersion: INSIGHTS_CATALOG.version,
        valuesHash: accountValuesHash(counts, insights),
        extra: part.insights ? { follows_semantics: ACCOUNT_FOLLOWS_BREAKDOWN.semantics } : (existing?.extra ?? {}),
        counts: part.counts ?? null,
        insights: part.insights ?? null,
      };
    });
}

function stateOf(row: AccountMetricsCollection): AccountRunState {
  return {
    status: row.status,
    pauseReason: row.pauseReason,
    pausedAt: row.pausedAt,
    nextDueAt: row.nextDueAt,
    runDate: row.runDate,
    runAttempts: row.runAttempts,
    runDeferrals: row.runDeferrals,
    lastRunDate: row.lastRunDate,
    lastCollectedAt: row.lastCollectedAt,
    lastAttemptAt: row.lastAttemptAt,
    lastErrorCode: row.lastErrorCode,
    lastPlatformStatus: row.lastPlatformStatus,
    lastPlatformCode: row.lastPlatformCode,
    lastPlatformSubcode: row.lastPlatformSubcode,
  };
}

function platformNumbers(detail: PlatformErrorDetail | undefined) {
  return { lastPlatformStatus: detail?.status ?? null, lastPlatformCode: detail?.code ?? null, lastPlatformSubcode: detail?.subcode ?? null };
}

function pausedState(base: AccountRunState, reason: PauseReason, now: Date): AccountRunState {
  return { ...base, status: 'paused', pauseReason: reason, pausedAt: now.toISOString(), nextDueAt: null, lastErrorCode: reason };
}

/** One claimed account. Never throws (a failure of our own side releases the row: it stays due). */
export async function processClaimedAccountMetrics(row: AccountMetricsCollection, deps: AccountMetricsDeps): Promise<AccountCollectionOutcome> {
  const started = deps.now();
  const base = { accountMetricsId: row.id, socialAccountId: row.socialAccountId, organizationId: row.organizationId };
  const done = (outcome: AccountCollectionOutcome, extra: MetricsLogEntry = {}): AccountCollectionOutcome => {
    deps.log('account_metrics', { ...base, result: outcome.result, category: outcome.category ?? null, ...extra, durationMs: deps.now().getTime() - started.getTime() });
    return outcome;
  };
  const record = async (state: AccountRunState, writes: AccountSnapshotWrite[], outcome: AccountCollectionOutcome, extra: MetricsLogEntry = {}) =>
    (await deps.record(row, state, writes)) ? done(outcome, { ...extra, days: writes.length }) : done({ result: 'lock_lost' }, extra);

  try {
    const now = deps.now();
    if (row.status !== 'active') {
      await deps.release(row);
      return done({ result: 'released' });
    }
    const timeZone = resolveTimeZone(await deps.loadTimeZone(row));
    const plan = planAccountRun({ lastRunDate: row.lastRunDate, timeZone }, now);
    if (plan.action === 'wait') {
      const nextDueAt = plan.at.toISOString();
      return record({ ...stateOf(row), nextDueAt }, [], { result: 'waiting' }, { nextDueAt });
    }

    const { runDate } = plan;
    const counters = row.runDate === runDate ? { attempts: row.runAttempts, deferrals: row.runDeferrals } : { attempts: 0, deferrals: 0 };
    const extra = { runDate };

    const account = await deps.loadAccount(row);
    const problem = accountProblem(account, row, now);
    if (problem) {
      const category = problem === 'missing_permission' || problem === 'token_invalid' ? problem : undefined;
      return record(pausedState(stateOf(row), problem, now), [], { result: 'paused', category }, { ...extra, pauseReason: problem });
    }

    let token: SecretToken;
    try {
      token = await deps.loadToken(account!);
    } catch {
      await deps.flagAccount(account!);
      return record(pausedState(stateOf(row), 'token_invalid', now), [], { result: 'paused', category: 'token_invalid' }, { ...extra, pauseReason: 'token_invalid' });
    }

    const storedRows = await deps.loadDays(row, oldestDateOf(runDate), addDays(runDate, -1));
    const stored = new Map(storedRows.map((day) => [day.metricDate, day]));
    const wanted = datesToCollect(runDate, new Map(storedRows.map((day) => [day.metricDate, { countsCollected: day.counts !== null, settled: day.settled }])));
    const parts: Parts = new Map();
    const attemptBase: AccountRunState = {
      ...stateOf(row),
      runDate,
      runAttempts: counters.attempts,
      runDeferrals: counters.deferrals,
      lastAttemptAt: now.toISOString(),
    };
    let calls = 0;

    try {
      if (wanted.countsDate) {
        calls++;
        const counts = await deps.reader.accountCounts(token);
        parts.set(wanted.countsDate, { counts: { collectedAt: deps.now().toISOString(), ...counts } });
      }
      for (const date of wanted.insightDates) {
        // A row keeps the zone of its first write: its window is read in that zone.
        const window = dayWindow(date, stored.get(date)?.timeZone ?? timeZone);
        const day = await readDay(deps.reader, token, row.externalAccountId, window);
        calls += day.calls;
        parts.set(date, { ...parts.get(date), insights: { ...day.part, collectedAt: deps.now().toISOString() } });
      }
      const at = deps.now();
      const state: AccountRunState = {
        ...attemptBase,
        status: 'active',
        nextDueAt: runAtOf(addDays(runDate, 1), timeZone).toISOString(),
        lastRunDate: runDate,
        runAttempts: 0,
        runDeferrals: 0,
        lastCollectedAt: at.toISOString(),
        lastErrorCode: null,
        ...platformNumbers(undefined),
      };
      return record(state, buildWrites(parts, stored, timeZone, at), { result: 'collected' }, { ...extra, calls, insightDays: wanted.insightDates.length, counts: wanted.countsDate !== null });
    } catch (error) {
      const category: InsightsErrorCategory = error instanceof InsightsReadError ? error.category : 'unknown';
      const detail = error instanceof InsightsReadError ? error.detail : undefined;
      const at = deps.now();
      const numbers = { platformStatus: detail?.status ?? null, platformCode: detail?.code ?? null, platformSubcode: detail?.subcode ?? null, retryAfterMs: detail?.retryAfterMs ?? null };
      // What was read before the failure is kept (each part is written once and never read again).
      const writes = buildWrites(parts, stored, timeZone, at);
      const failed: AccountRunState = {
        ...attemptBase,
        lastErrorCode: category,
        ...platformNumbers(detail),
        lastCollectedAt: writes.length > 0 ? at.toISOString() : row.lastCollectedAt,
      };
      const decision = decideAccountFailure({ category, retryAfterMs: detail?.retryAfterMs, counters, now: at, random: deps.random });

      if (decision.action === 'pause') {
        if (decision.flagAccount) await deps.flagAccount(account!);
        return record({ ...pausedState(failed, decision.reason, at), lastErrorCode: category }, writes, { result: 'paused', category }, { ...extra, ...numbers, calls, pauseReason: decision.reason });
      }
      if (decision.action === 'retry') {
        const state: AccountRunState = { ...failed, status: 'active', nextDueAt: decision.at.toISOString(), runAttempts: decision.counters.attempts, runDeferrals: decision.counters.deferrals };
        return record(state, writes, { result: 'retry_scheduled', category }, { ...extra, ...numbers, calls, nextDueAt: state.nextDueAt });
      }
      // The run of this day ends; the pending days come back tomorrow (within the window).
      const state: AccountRunState = {
        ...failed,
        status: 'active',
        nextDueAt: runAtOf(addDays(runDate, 1), timeZone).toISOString(),
        lastRunDate: runDate,
        runAttempts: decision.counters.attempts,
        runDeferrals: decision.counters.deferrals,
      };
      return record(state, writes, { result: 'run_ended', category }, { ...extra, ...numbers, calls });
    }
  } catch (error) {
    console.error('[account-metrics] could not process a collection', errorSummary(error));
    try {
      await deps.release(row);
    } catch {
      // The lock goes stale and the next tick takes it over.
    }
    return done({ result: 'error' });
  }
}

export type AccountMetricsSummary = {
  claimed: number;
  collected: number;
  waiting: number;
  retryScheduled: number;
  runEnded: number;
  paused: number;
  released: number;
  lockLost: number;
  errors: number;
};

export function emptyAccountMetricsSummary(): AccountMetricsSummary {
  return { claimed: 0, collected: 0, waiting: 0, retryScheduled: 0, runEnded: 0, paused: 0, released: 0, lockLost: 0, errors: 0 };
}

const SUMMARY_KEY: Record<AccountCollectionResult, keyof AccountMetricsSummary> = {
  collected: 'collected',
  waiting: 'waiting',
  retry_scheduled: 'retryScheduled',
  run_ended: 'runEnded',
  paused: 'paused',
  released: 'released',
  lock_lost: 'lockLost',
  error: 'errors',
};

/** The account phase of one tick, within its budget; accounts still waiting when the time ran out are given back untouched. */
export async function runAccountMetricsPhase(
  deps: AccountMetricsDeps,
  budget: { concurrency: number; timeBudgetMs: number } = ACCOUNT_METRICS_POLICY,
): Promise<AccountMetricsSummary> {
  const summary = emptyAccountMetricsSummary();
  const started = deps.now().getTime();
  const queue = await deps.claim();
  summary.claimed = queue.length;

  async function lane() {
    for (let row = queue.shift(); row; row = queue.shift()) {
      if (deps.now().getTime() - started >= budget.timeBudgetMs) {
        await deps.release(row).catch(() => undefined);
        summary.released++;
        continue;
      }
      const outcome = await processClaimedAccountMetrics(row, deps);
      summary[SUMMARY_KEY[outcome.result]]++;
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, budget.concurrency) }, lane));
  return summary;
}
