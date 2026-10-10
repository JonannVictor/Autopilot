// Scheduler (Etapa 3) types and policy. The scheduler only decides "what needs
// to happen now?" — scheduled publications whose time came, retries, attempts
// whose lock went stale, tokens to renew — and hands each publication to the
// Publishing Engine (lib/publishing), which decides "how to publish".
// No server imports: the UI reads the policy too.

import type { AttemptTrigger, Publication, SocialAccount } from '@/lib/publishing/types';

export type { AttemptTrigger };

/** One place for every limit (the clock in migration 0020 mirrors the intervals marked "SQL"). */
export const SCHEDULER_POLICY = {
  /** Publications taken per tick (each runs the Publishing Engine; they run in parallel). */
  claimLimit: 5,
  /** A "publishing" row whose lock is older than this is taken over (SQL; = PUBLISHING_STALE_MS). */
  staleAfterMs: 10 * 60 * 1000,
  /** A scheduled publication this late goes "failed" (schedule_missed) instead of going out. */
  maxLateMs: 6 * 60 * 60 * 1000,
  /** Earliest and latest time a publication can be scheduled for, from now. */
  minLeadMs: 5 * 60 * 1000,
  maxHorizonMs: 90 * 24 * 60 * 60 * 1000,
  /** Renew the token when it expires within this window (SQL). */
  renewalWindowMs: 10 * 24 * 60 * 60 * 1000,
  /** Instagram refreshes only tokens at least this old (SQL; = REFRESH_MIN_AGE_MS). */
  renewalMinAgeMs: 24 * 60 * 60 * 1000,
  /** A failed renewal is tried again after this (SQL). */
  renewalRetryMs: 6 * 60 * 60 * 1000,
  /** A transient renewal failure this close to the expiry asks for a new connection. */
  renewalGiveUpMs: 24 * 60 * 60 * 1000,
  /** Accounts renewed per tick. */
  renewalLimit: 5,
} as const;

/** The state a publication was claimed from (claim_due_publications). */
export type ClaimedFrom = 'scheduled' | 'pending' | 'publishing';

export type ClaimedPublication = { publication: Publication; claimedFrom: ClaimedFrom };

export function triggerFor(claimedFrom: ClaimedFrom): AttemptTrigger {
  if (claimedFrom === 'scheduled') return 'scheduled';
  if (claimedFrom === 'pending') return 'retry';
  return 'recovery';
}

/** What one scheduler run did (logged as one line; no ids of tokens, no URLs). */
export type TickSummary = {
  claimed: number;
  published: number;
  failed: number;
  retryScheduled: number;
  uncertain: number;
  /** Claimed but not ready any more (failed before calling the platform). */
  notReady: number;
  renewed: number;
  renewalFailed: number;
  expired: number;
  /** Metrics phase (lib/insights): rows claimed, snapshots written, retries, paused, given back untouched. */
  metricsClaimed: number;
  metricsCollected: number;
  metricsRetryScheduled: number;
  metricsPaused: number;
  metricsReleased: number;
  /** Account metrics phase (lib/insights/account-collector.ts): accounts claimed, runs collected, retries, paused, given back. */
  accountMetricsClaimed: number;
  accountMetricsCollected: number;
  accountMetricsRetryScheduled: number;
  accountMetricsPaused: number;
  accountMetricsReleased: number;
  durationMs: number;
};

/** An account claimed for renewal. */
export type RenewalCandidate = SocialAccount;
