// The metrics phase of a scheduler tick (Etapa 4.2), after publishing and
// token renewal: publishing never waits for it, and it has its own budget
// (claimLimit rows, `concurrency` at a time, no new collection after
// timeBudgetMs). For each claimed row:
//  1. plan (lib/insights/policy.ts): checkpoints whose window passed become
//     "missed"; nothing due yet → wait; nothing left → the collection ends.
//     None of this calls the platform;
//  2. the account must still be readable (connected, not expired, the same
//     Instagram account, the insights permission) — otherwise the account's
//     collection is paused, without a call;
//  3. one call (GET /<MEDIA_ID>/insights, metrics of the catalog); when the
//     platform refuses a metric, each one is asked alone (bounded) and the
//     refused ones are null;
//  4. the snapshot and the new state are written together, only while this
//     claim holds the lock (record_publication_metric_checkpoint).
// Framework-agnostic: every dependency is injected (tests use fakes). Never
// logs a token, a URL or a platform message: ids, categories and numbers.

import { INSIGHTS_CATALOG, INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { InsightsReadError, type InsightValue, type InsightsErrorCategory } from '@/lib/publishing/adapters/instagram-insights';
import { errorSummary, type PlatformErrorDetail } from '@/lib/publishing/errors';
import type { SecretToken, SocialAccount } from '@/lib/publishing/types';
import { valuesHash } from './hash';
import { decideFailure, METRICS_POLICY, metricsToRequest, planNext, type CheckpointWindow } from './policy';
import type { CheckpointMap, MetricsState, MetricValues, PauseReason, PublicationMetrics, SnapshotInput } from './types';

/** What the collector needs from the platform adapter (the Instagram adapter has it). */
export type InsightsReader = {
  mediaInsights(token: SecretToken, mediaId: string, metrics: readonly string[]): Promise<InsightValue[]>;
};

export function insightsReaderOf(adapter: unknown): InsightsReader | null {
  return typeof (adapter as Partial<InsightsReader> | null)?.mediaInsights === 'function' ? (adapter as InsightsReader) : null;
}

export type MetricsLogEntry = Record<string, string | number | boolean | null>;

export type MetricsDeps = {
  reader: InsightsReader;
  claim(): Promise<PublicationMetrics[]>;
  /** The organization's account of the row's platform (null: none). */
  loadAccount(row: PublicationMetrics): Promise<SocialAccount | null>;
  /** The decrypted token of the account; throws when it cannot be read (missing, another key). */
  loadToken(account: SocialAccount): Promise<SecretToken>;
  record(row: PublicationMetrics, state: MetricsState, snapshot: SnapshotInput | null): Promise<boolean>;
  release(row: PublicationMetrics): Promise<void>;
  /** Pauses every active collection of the row's account. */
  pauseAccount(row: PublicationMetrics, reason: PauseReason): Promise<number>;
  /** The token stopped working: the account asks for a new connection (like publishing does). */
  flagAccount(account: SocialAccount): Promise<void>;
  log(event: 'metrics', entry: MetricsLogEntry): void;
  now(): Date;
  random(): number;
};

export type CollectionResult =
  | 'collected'
  | 'waiting'
  | 'retry_scheduled'
  | 'checkpoint_ended'
  | 'finished'
  | 'failed'
  | 'paused'
  | 'released'
  | 'lock_lost'
  | 'error';

export type CollectionOutcome = { result: CollectionResult; category?: InsightsErrorCategory };

/** Why the account cannot be read now (null: it can). */
export function accountProblem(account: SocialAccount | null, row: Pick<PublicationMetrics, 'socialAccountId' | 'externalAccountId'>, now: Date): PauseReason | null {
  if (!account || account.status === 'disconnected') return 'account_disconnected';
  if (account.id !== row.socialAccountId || account.externalAccountId !== row.externalAccountId) return 'account_changed';
  if (account.status !== 'connected') return 'token_invalid';
  if (account.expiresAt && new Date(account.expiresAt).getTime() <= now.getTime()) return 'token_invalid';
  if (!account.permissions.includes(INSIGHTS_PERMISSION)) return 'missing_permission';
  return null;
}

/** The values of the requested metrics: a number, or null when the answer did not carry one. */
export function valuesOf(requested: readonly string[], answer: InsightValue[]): MetricValues {
  const values: MetricValues = {};
  for (const metric of requested) {
    const found = answer.find((entry) => entry.name === metric);
    values[metric] = found && typeof found.value === 'number' && Number.isFinite(found.value) ? found.value : null;
  }
  return values;
}

/**
 * Reads the metrics in one call. When the platform refuses the request
 * because of a metric, asks each metric alone: the refused ones are null and
 * listed; any other failure stops. Every metric refused → metric_unsupported.
 * `read` is one platform call for the given metrics (media or account).
 */
export async function readWithFallback(
  read: (metrics: readonly string[]) => Promise<InsightValue[]>,
  metrics: readonly string[],
): Promise<{ values: MetricValues; unsupported: string[]; calls: number }> {
  try {
    return { values: valuesOf(metrics, await read(metrics)), unsupported: [], calls: 1 };
  } catch (error) {
    if (!(error instanceof InsightsReadError) || error.category !== 'metric_unsupported' || metrics.length < 2) throw error;
  }
  const values: MetricValues = {};
  const unsupported: string[] = [];
  let calls = 1;
  let refusal: InsightsReadError | null = null;
  for (const metric of metrics) {
    calls++;
    try {
      values[metric] = valuesOf([metric], await read([metric]))[metric];
    } catch (error) {
      if (!(error instanceof InsightsReadError) || error.category !== 'metric_unsupported') throw error;
      values[metric] = null;
      unsupported.push(metric);
      refusal = error;
    }
  }
  if (refusal && unsupported.length === metrics.length) throw refusal;
  return { values, unsupported, calls };
}

/** The metrics of one media (readWithFallback over GET /<MEDIA_ID>/insights). */
export async function readMetrics(
  reader: InsightsReader,
  token: SecretToken,
  mediaId: string,
  metrics: readonly string[],
): Promise<{ values: MetricValues; unsupported: string[]; calls: number }> {
  return readWithFallback((asked) => reader.mediaInsights(token, mediaId, asked), metrics);
}

export function buildSnapshot(
  row: Pick<PublicationMetrics, 'publishedAt'>,
  window: CheckpointWindow,
  requested: readonly string[],
  read: { values: MetricValues; unsupported: string[] },
  now: Date,
): SnapshotInput {
  return {
    checkpoint: window.checkpoint,
    dueAt: window.dueAt.toISOString(),
    collectedAt: now.toISOString(),
    ageSeconds: Math.max(0, Math.floor((now.getTime() - new Date(row.publishedAt).getTime()) / 1000)),
    apiVersion: INSIGHTS_CATALOG.apiVersion,
    catalogVersion: INSIGHTS_CATALOG.version,
    requestedMetrics: [...requested],
    metricValues: read.values,
    unsupportedMetrics: read.unsupported,
    complete: requested.every((metric) => typeof read.values[metric] === 'number'),
    valuesHash: valuesHash(read.values),
  };
}

function stateOf(row: PublicationMetrics): MetricsState {
  return {
    status: row.status,
    pauseReason: row.pauseReason,
    pausedAt: row.pausedAt,
    checkpoints: row.checkpoints,
    nextCheckpoint: row.nextCheckpoint,
    nextDueAt: row.nextDueAt,
    attemptsTotal: row.attemptsTotal,
    lastAttemptAt: row.lastAttemptAt,
    lastErrorCode: row.lastErrorCode,
    lastPlatformStatus: row.lastPlatformStatus,
    lastPlatformCode: row.lastPlatformCode,
    lastPlatformSubcode: row.lastPlatformSubcode,
    completedAt: row.completedAt,
  };
}

/** The state after the plan: waiting for the next checkpoint (due now if already due) or ended. */
function advance(row: PublicationMetrics, base: MetricsState, checkpoints: CheckpointMap, now: Date): { state: MetricsState; result: CollectionResult } {
  const planned = planNext({ kind: row.mediaKind, publishedAt: row.publishedAt, checkpoints }, now);
  if (planned.next.action === 'finish') {
    return {
      state: { ...base, status: planned.next.status, checkpoints: planned.checkpoints, nextCheckpoint: null, nextDueAt: null, completedAt: now.toISOString() },
      result: 'finished',
    };
  }
  const { window } = planned.next;
  return {
    state: { ...base, status: 'active', checkpoints: planned.checkpoints, nextCheckpoint: window.checkpoint, nextDueAt: window.dueAt.toISOString(), completedAt: null },
    result: 'waiting',
  };
}

function platformNumbers(detail: PlatformErrorDetail | undefined) {
  return { lastPlatformStatus: detail?.status ?? null, lastPlatformCode: detail?.code ?? null, lastPlatformSubcode: detail?.subcode ?? null };
}

/** One claimed row. Never throws (a failure of our own side releases the row: it stays due). */
export async function processClaimedMetrics(row: PublicationMetrics, deps: MetricsDeps): Promise<CollectionOutcome> {
  const started = deps.now();
  const base = { publicationMetricId: row.id, publicationId: row.publicationId, organizationId: row.organizationId, kind: row.mediaKind };
  const done = (outcome: CollectionOutcome, extra: MetricsLogEntry = {}): CollectionOutcome => {
    deps.log('metrics', { ...base, result: outcome.result, category: outcome.category ?? null, ...extra, durationMs: deps.now().getTime() - started.getTime() });
    return outcome;
  };
  const record = async (state: MetricsState, snapshot: SnapshotInput | null, outcome: CollectionOutcome, extra: MetricsLogEntry = {}) =>
    (await deps.record(row, state, snapshot)) ? done(outcome, extra) : done({ result: 'lock_lost' }, extra);

  try {
    const now = deps.now();
    const planned = planNext({ kind: row.mediaKind, publishedAt: row.publishedAt, checkpoints: row.checkpoints }, now);

    // A paused row is only claimed to be closed once its last checkpoint passed.
    if (row.status === 'paused') {
      if (planned.next.action !== 'finish') {
        await deps.release(row);
        return done({ result: 'released' });
      }
      const { state } = advance(row, stateOf(row), planned.checkpoints, now);
      return record(state, null, { result: 'finished' }, { status: state.status });
    }

    if (planned.next.action !== 'collect') {
      const { state, result } = advance(row, stateOf(row), planned.checkpoints, now);
      return record(state, null, { result }, { status: state.status, checkpoint: state.nextCheckpoint });
    }

    const { window, state: checkpointState } = planned.next;
    const extra = { checkpoint: window.checkpoint };

    const account = await deps.loadAccount(row);
    const problem = accountProblem(account, row, now);
    if (problem) {
      await deps.pauseAccount(row, problem);
      const category = problem === 'missing_permission' || problem === 'token_invalid' ? problem : undefined;
      return done({ result: 'paused', category }, { ...extra, pauseReason: problem });
    }

    let token: SecretToken;
    try {
      token = await deps.loadToken(account!);
    } catch {
      await deps.flagAccount(account!);
      await deps.pauseAccount(row, 'token_invalid');
      return done({ result: 'paused', category: 'token_invalid' }, { ...extra, pauseReason: 'token_invalid' });
    }

    const requested = metricsToRequest(row.mediaKind);
    const attemptBase: MetricsState = { ...stateOf(row), checkpoints: planned.checkpoints, attemptsTotal: row.attemptsTotal + 1, lastAttemptAt: now.toISOString() };
    try {
      const read = await readMetrics(deps.reader, token, row.mediaId, requested);
      const collectedAt = deps.now();
      const snapshot = buildSnapshot(row, window, requested, read, collectedAt);
      const checkpoints: CheckpointMap = {
        ...planned.checkpoints,
        [window.checkpoint]: { ...checkpointState, status: 'collected', attempts: checkpointState.attempts + 1, error: null, at: collectedAt.toISOString() },
      };
      const { state } = advance(row, { ...attemptBase, lastErrorCode: null, ...platformNumbers(undefined) }, checkpoints, collectedAt);
      return record(state, snapshot, { result: 'collected' }, { ...extra, complete: snapshot.complete, unsupported: read.unsupported.length, calls: read.calls });
    } catch (error) {
      const category: InsightsErrorCategory = error instanceof InsightsReadError ? error.category : 'unknown';
      const detail = error instanceof InsightsReadError ? error.detail : undefined;
      const numbers = { platformStatus: detail?.status ?? null, platformCode: detail?.code ?? null, platformSubcode: detail?.subcode ?? null };
      const failed: MetricsState = { ...attemptBase, lastErrorCode: category, ...platformNumbers(detail) };
      const decision = decideFailure({ kind: row.mediaKind, category, state: checkpointState, window, now: deps.now(), random: deps.random });

      if (decision.action === 'pause') {
        if (decision.flagAccount) await deps.flagAccount(account!);
        await deps.pauseAccount(row, decision.reason);
        return done({ result: 'paused', category }, { ...extra, ...numbers, pauseReason: decision.reason });
      }
      if (decision.action === 'retry') {
        const state: MetricsState = {
          ...failed,
          status: 'active',
          checkpoints: { ...planned.checkpoints, [window.checkpoint]: decision.state },
          nextCheckpoint: window.checkpoint,
          nextDueAt: decision.at.toISOString(),
        };
        return record(state, null, { result: 'retry_scheduled', category }, { ...extra, ...numbers, nextDueAt: state.nextDueAt });
      }
      if (decision.action === 'fail') {
        const state: MetricsState = {
          ...failed,
          status: 'failed',
          checkpoints: { ...planned.checkpoints, [window.checkpoint]: decision.state },
          nextCheckpoint: null,
          nextDueAt: null,
          completedAt: deps.now().toISOString(),
        };
        return record(state, null, { result: 'failed', category }, { ...extra, ...numbers });
      }
      const { state } = advance(row, failed, { ...planned.checkpoints, [window.checkpoint]: decision.state }, deps.now());
      return record(state, null, { result: 'checkpoint_ended', category }, { ...extra, ...numbers, checkpointStatus: decision.state.status, next: state.nextCheckpoint });
    }
  } catch (error) {
    // Our own side (database, decryption plumbing): give the row back, it stays due.
    console.error('[metrics] could not process a collection', errorSummary(error));
    try {
      await deps.release(row);
    } catch {
      // The lock goes stale and the next tick takes it over.
    }
    return done({ result: 'error' });
  }
}

export type MetricsSummary = {
  claimed: number;
  collected: number;
  waiting: number;
  retryScheduled: number;
  checkpointEnded: number;
  finished: number;
  failed: number;
  paused: number;
  released: number;
  lockLost: number;
  errors: number;
};

export function emptyMetricsSummary(): MetricsSummary {
  return { claimed: 0, collected: 0, waiting: 0, retryScheduled: 0, checkpointEnded: 0, finished: 0, failed: 0, paused: 0, released: 0, lockLost: 0, errors: 0 };
}

const SUMMARY_KEY: Record<CollectionResult, keyof MetricsSummary> = {
  collected: 'collected',
  waiting: 'waiting',
  retry_scheduled: 'retryScheduled',
  checkpoint_ended: 'checkpointEnded',
  finished: 'finished',
  failed: 'failed',
  paused: 'paused',
  released: 'released',
  lock_lost: 'lockLost',
  error: 'errors',
};

/**
 * The metrics phase of one tick, within its budget. Rows of an account that
 * hit the rate limit or was paused in this tick are given back untouched;
 * so are the rows still waiting when the time budget ran out.
 */
export async function runMetricsPhase(
  deps: MetricsDeps,
  budget: { concurrency: number; timeBudgetMs: number } = METRICS_POLICY,
): Promise<MetricsSummary> {
  const summary = emptyMetricsSummary();
  const started = deps.now().getTime();
  const queue = await deps.claim();
  summary.claimed = queue.length;
  const blocked = new Set<string>();

  async function lane() {
    for (let row = queue.shift(); row; row = queue.shift()) {
      if (blocked.has(row.socialAccountId) || deps.now().getTime() - started >= budget.timeBudgetMs) {
        await deps.release(row).catch(() => undefined);
        summary.released++;
        continue;
      }
      const outcome = await processClaimedMetrics(row, deps);
      summary[SUMMARY_KEY[outcome.result]]++;
      if (outcome.result === 'paused' || outcome.category === 'rate_limited') blocked.add(row.socialAccountId);
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, budget.concurrency) }, lane));
  return summary;
}
