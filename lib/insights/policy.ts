// Metrics collection policy (Etapa 4.2): the ONE place for the checkpoints,
// their windows, the retries and the per-tick budget. Pure (the worker passes
// the clock and the random source); no server imports.
//
// A checkpoint is collected between its due time (published + offset) and
// its deadline (due + window). Past the deadline it is "missed": a value read
// later would not be the value at that age, so it is never collected late.
// D7 is the main checkpoint, D30 the long-tail reference. A story lives 24 h:
// nothing is tried after STORY_CUTOFF_MS.
//
// Failures (categories of lib/publishing/adapters/instagram-insights.ts):
//  - temporary / unknown (Meta 5xx, code 1/2, timeouts): retried a few times
//    inside the window; then THAT checkpoint is "failed" and the next ones are
//    tried normally (a temporary failure never ends the collection);
//  - rate_limited: put off (not counted as an attempt), a bounded number of
//    times, inside the window;
//  - insufficient_audience: the checkpoint ends without numbers, the next
//    ones go on;
//  - metric_unsupported: the refused metrics are null (the collector asks
//    one by one); all refused: the checkpoint is "failed";
//  - media_unavailable: permanent, the collection ends ("failed");
//  - missing_permission / token_invalid: the collection of the account is
//    paused until it is reconnected.

import {
  confirmedMediaMetrics,
  mediaMetricsOf,
  type InsightsMediaKind,
  type MediaMetric,
} from '@/lib/publishing/adapters/instagram-catalog';
import type { InsightsErrorCategory } from '@/lib/publishing/adapters/instagram-insights';
import type { CheckpointMap, CheckpointState, MetricsStatus, PauseReason } from './types';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type CheckpointSpec = { name: string; offsetMs: number; windowMs: number };

/** Checkpoints of each kind of media, in order. */
export const CHECKPOINTS: Record<InsightsMediaKind, readonly CheckpointSpec[]> = {
  feed: [
    { name: 'h6', offsetMs: 6 * HOUR, windowMs: 3 * HOUR },
    { name: 'h24', offsetMs: 24 * HOUR, windowMs: 6 * HOUR },
    { name: 'h72', offsetMs: 72 * HOUR, windowMs: 12 * HOUR },
    { name: 'd7', offsetMs: 7 * DAY, windowMs: 24 * HOUR },
    { name: 'd14', offsetMs: 14 * DAY, windowMs: 48 * HOUR },
    { name: 'd30', offsetMs: 30 * DAY, windowMs: 72 * HOUR },
  ],
  story: [
    { name: 'h2', offsetMs: 2 * HOUR, windowMs: 1 * HOUR },
    { name: 'h8', offsetMs: 8 * HOUR, windowMs: 2 * HOUR },
    { name: 'h16', offsetMs: 16 * HOUR, windowMs: 2 * HOUR },
    { name: 'h22', offsetMs: 22 * HOUR, windowMs: 1 * HOUR + 45 * MINUTE },
  ],
};

/** The main checkpoint of a feed post and the long-tail reference. */
export const PRIMARY_CHECKPOINT = 'd7';
export const LONG_TAIL_CHECKPOINT = 'd30';

/** A story disappears 24 h after it is published; nothing is tried after the cutoff. */
export const STORY_LIFETIME_MS = 24 * HOUR;
export const STORY_CUTOFF_MS = 23 * HOUR + 45 * MINUTE;

/** Every limit of the collection (the values marked "SQL" are mirrored in migration 0023). */
export const METRICS_POLICY = {
  /** Checkpoints taken per scheduler tick. */
  claimLimit: 10,
  /** Collections running at the same time in a tick. */
  concurrency: 2,
  /** No new collection starts after this much time in the metrics phase of a tick. */
  timeBudgetMs: 60 * 1000,
  /** A row locked longer than this is taken over (SQL). */
  staleAfterMs: 5 * MINUTE,
  /** Calls per checkpoint for temporary failures (the first + retries). */
  maxAttempts: 3,
  /** Delay after attempt n (index n - 1), ±retryJitter. */
  retryDelaysMs: { feed: [10 * MINUTE, 30 * MINUTE], story: [5 * MINUTE, 15 * MINUTE] } satisfies Record<InsightsMediaKind, number[]>,
  retryJitter: 0.2,
  /** Rate limit: put off by this much, at most maxDeferrals times per checkpoint. */
  rateLimitDelayMs: { feed: 30 * MINUTE, story: 10 * MINUTE } satisfies Record<InsightsMediaKind, number>,
  maxDeferrals: 4,
  /** A paused row this old has no checkpoint left: closed without a call (SQL). */
  horizonMs: { feed: 33 * DAY, story: STORY_LIFETIME_MS } satisfies Record<InsightsMediaKind, number>,
  /** Rows created per backfill call (no platform call). */
  backfillLimit: 50,
} as const;

/**
 * Metrics asked for at each collection. Feed: only what a real call
 * confirmed (reposts is "unavailable" on v25.0 and never asked for). Story:
 * everything not known to be unavailable (no real story was available to
 * confirm them yet; a refused one is recorded as unsupported and null).
 */
export function metricsToRequest(kind: InsightsMediaKind): MediaMetric[] {
  if (kind === 'feed') return confirmedMediaMetrics('feed');
  return mediaMetricsOf('story')
    .filter(([, spec]) => spec.status !== 'unavailable')
    .map(([name]) => name);
}

export type CheckpointWindow = { checkpoint: string; dueAt: Date; deadlineAt: Date };

export function checkpointWindow(kind: InsightsMediaKind, spec: CheckpointSpec, publishedAt: Date | string): CheckpointWindow {
  const published = new Date(publishedAt).getTime();
  const due = published + spec.offsetMs;
  let deadline = due + spec.windowMs;
  if (kind === 'story') deadline = Math.min(deadline, published + STORY_CUTOFF_MS);
  return { checkpoint: spec.name, dueAt: new Date(due), deadlineAt: new Date(deadline) };
}

export function checkpointSpec(kind: InsightsMediaKind, name: string): CheckpointSpec | null {
  return CHECKPOINTS[kind].find((spec) => spec.name === name) ?? null;
}

const ENDED: ReadonlySet<string> = new Set(['collected', 'insufficient_audience', 'missed', 'failed']);

export function isEnded(state: CheckpointState | undefined): boolean {
  return Boolean(state && ENDED.has(state.status));
}

export function emptyCheckpoint(): CheckpointState {
  return { status: 'pending', attempts: 0, deferrals: 0, error: null, at: null };
}

/** How a finished collection ends: something collected → completed; nothing → expired_uncollected. */
export function finalStatusOf(checkpoints: CheckpointMap): Extract<MetricsStatus, 'completed' | 'expired_uncollected'> {
  return Object.values(checkpoints).some((state) => state.status === 'collected') ? 'completed' : 'expired_uncollected';
}

export type NextStep =
  | { action: 'wait'; window: CheckpointWindow }
  | { action: 'collect'; window: CheckpointWindow; state: CheckpointState }
  | { action: 'finish'; status: Extract<MetricsStatus, 'completed' | 'expired_uncollected'> };

/**
 * What to do with a collection now: the first checkpoint that has not ended
 * is collected when its time came, waited for when it did not; every one whose
 * deadline passed on the way is marked "missed" (returned in `checkpoints`).
 * No checkpoint left: the collection ends.
 */
export function planNext(
  input: { kind: InsightsMediaKind; publishedAt: Date | string; checkpoints: CheckpointMap },
  now: Date,
): { checkpoints: CheckpointMap; next: NextStep } {
  const checkpoints: CheckpointMap = { ...input.checkpoints };
  for (const spec of CHECKPOINTS[input.kind]) {
    const state = checkpoints[spec.name];
    if (isEnded(state)) continue;
    const window = checkpointWindow(input.kind, spec, input.publishedAt);
    if (now.getTime() > window.deadlineAt.getTime()) {
      checkpoints[spec.name] = { ...(state ?? emptyCheckpoint()), status: 'missed', at: now.toISOString() };
      continue;
    }
    if (now.getTime() < window.dueAt.getTime()) return { checkpoints, next: { action: 'wait', window } };
    return { checkpoints, next: { action: 'collect', window, state: state ?? emptyCheckpoint() } };
  }
  return { checkpoints, next: { action: 'finish', status: finalStatusOf(checkpoints) } };
}

export type FailureDecision =
  /** Try this checkpoint again at `at` (it stays pending). */
  | { action: 'retry'; at: Date; state: CheckpointState }
  /** This checkpoint ended (failed or without audience); the next ones go on. */
  | { action: 'checkpoint_ended'; state: CheckpointState }
  /** Permanent: the whole collection ends as "failed". */
  | { action: 'fail'; state: CheckpointState }
  /** Token or permission: the collection of the account waits for a reconnection. */
  | { action: 'pause'; reason: PauseReason; flagAccount: boolean };

/** What a failed collection of a checkpoint leads to. `random` in [0, 1). */
export function decideFailure({
  kind,
  category,
  state,
  window,
  now,
  random = Math.random,
}: {
  kind: InsightsMediaKind;
  category: InsightsErrorCategory;
  /** The checkpoint's state BEFORE this call. */
  state: CheckpointState;
  window: CheckpointWindow;
  now: Date;
  random?: () => number;
}): FailureDecision {
  const at = now.toISOString();
  const attempts = state.attempts + 1;
  const ended = (status: 'failed' | 'insufficient_audience'): CheckpointState => ({ ...state, attempts, status, error: category, at });

  switch (category) {
    case 'token_invalid':
      return { action: 'pause', reason: 'token_invalid', flagAccount: true };
    case 'missing_permission':
      return { action: 'pause', reason: 'missing_permission', flagAccount: false };
    case 'media_unavailable':
      return { action: 'fail', state: ended('failed') };
    case 'insufficient_audience':
      return { action: 'checkpoint_ended', state: ended('insufficient_audience') };
    case 'metric_unsupported':
      return { action: 'checkpoint_ended', state: ended('failed') };
    case 'rate_limited': {
      const deferrals = state.deferrals + 1;
      const retryAt = new Date(now.getTime() + METRICS_POLICY.rateLimitDelayMs[kind]);
      if (deferrals <= METRICS_POLICY.maxDeferrals && retryAt.getTime() <= window.deadlineAt.getTime()) {
        return { action: 'retry', at: retryAt, state: { ...state, deferrals, error: category } };
      }
      return { action: 'checkpoint_ended', state: { ...state, deferrals, status: 'failed', error: category, at } };
    }
    case 'temporary':
    case 'unknown': {
      const delays = METRICS_POLICY.retryDelaysMs[kind];
      if (attempts < METRICS_POLICY.maxAttempts) {
        const base = delays[Math.min(attempts, delays.length) - 1];
        const factor = 1 + (random() * 2 - 1) * METRICS_POLICY.retryJitter;
        const retryAt = new Date(now.getTime() + Math.round(base * factor));
        if (retryAt.getTime() <= window.deadlineAt.getTime()) {
          return { action: 'retry', at: retryAt, state: { ...state, attempts, error: category } };
        }
      }
      return { action: 'checkpoint_ended', state: ended('failed') };
    }
  }
}
