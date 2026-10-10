// Account metrics collection (Etapa 4.3) types. One account_metric_collections
// row per social account (the state of its daily collection) and one
// account_metric_snapshots row per account and local day (fill-once). No
// server imports.

import type { Platform } from '@/lib/publishing/types';
import type { PauseReason } from './types';

export const ACCOUNT_COLLECTION_STATUSES = ['active', 'paused'] as const;
export type AccountCollectionStatus = (typeof ACCOUNT_COLLECTION_STATUSES)[number];

/** Insight columns of a day row: the confirmed total_value metrics of the catalog + the derived follows/unfollows. */
export const ACCOUNT_INSIGHT_COLUMNS = [
  'reach',
  'views',
  'accounts_engaged',
  'total_interactions',
  'likes',
  'comments',
  'saves',
  'shares',
  'replies',
  'reposts',
  'profile_links_taps',
  'follows',
  'unfollows',
] as const;
export type AccountInsightColumn = (typeof ACCOUNT_INSIGHT_COLUMNS)[number];

/** Why a metric of a day has no number. */
export const UNAVAILABLE_REASONS = ['metric_unsupported', 'insufficient_audience', 'not_returned'] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

/** metric → breakdown → key → number, as Meta sent it. */
export type MetricBreakdowns = Record<string, Record<string, Record<string, number>>>;

export type AccountMetricsCollection = {
  id: string;
  organizationId: string;
  socialAccountId: string;
  platform: Platform;
  externalAccountId: string;
  status: AccountCollectionStatus;
  pauseReason: PauseReason | null;
  pausedAt: string | null;
  nextDueAt: string | null;
  /** Local day of the run in progress (its retries). */
  runDate: string | null;
  runAttempts: number;
  runDeferrals: number;
  /** Last local day whose run ended. */
  lastRunDate: string | null;
  lastCollectedAt: string | null;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  lastPlatformStatus: number | null;
  lastPlatformCode: number | null;
  lastPlatformSubcode: number | null;
  lockedAt: string | null;
  lockToken: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Everything record_account_metric_run() writes to the row (the lock is released). */
export type AccountRunState = Pick<
  AccountMetricsCollection,
  | 'status'
  | 'pauseReason'
  | 'pausedAt'
  | 'nextDueAt'
  | 'runDate'
  | 'runAttempts'
  | 'runDeferrals'
  | 'lastRunDate'
  | 'lastCollectedAt'
  | 'lastAttemptAt'
  | 'lastErrorCode'
  | 'lastPlatformStatus'
  | 'lastPlatformCode'
  | 'lastPlatformSubcode'
>;

/** GET /me as observed at `collectedAt` (NOT the value at 23:59 of the row's day). */
export type AccountCountsPart = { collectedAt: string; followersCount: number | null; followsCount: number | null; mediaCount: number | null };

/** The settled insights of one day, read over [since, until). */
export type AccountInsightsPart = {
  collectedAt: string;
  since: string;
  until: string;
  values: Record<AccountInsightColumn, number | null>;
  breakdowns: MetricBreakdowns;
  unavailable: Record<string, UnavailableReason>;
};

/** One day row to fill (each part only when it is still empty). */
export type AccountSnapshotWrite = {
  metricDate: string;
  timeZone: string;
  collectedAt: string;
  apiVersion: string;
  catalogVersion: string;
  valuesHash: string;
  extra: Record<string, string>;
  counts: AccountCountsPart | null;
  insights: AccountInsightsPart | null;
};

export type AccountMetricSnapshot = {
  id: string;
  organizationId: string;
  socialAccountId: string;
  externalAccountId: string;
  metricDate: string;
  timeZone: string;
  collectedAt: string;
  counts: AccountCountsPart | null;
  insights: AccountInsightsPart | null;
  apiVersion: string;
  catalogVersion: string;
  extra: Record<string, string>;
  valuesHash: string;
  settled: boolean;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** What /settings shows about the account collection. */
export type AccountMetricsStatusView = {
  state: 'active' | 'paused';
  lastCollectedAt: string | null;
  pauseReason: PauseReason | null;
};
