// Metrics collection (Etapa 4.2) types. One publication_metrics row per
// published publication (the state of its collection) and one snapshot per
// collected checkpoint (append-only). No server imports.

import type { InsightsMediaKind } from '@/lib/publishing/adapters/instagram-catalog';
import type { InsightsErrorCategory } from '@/lib/publishing/adapters/instagram-insights';
import type { Platform } from '@/lib/publishing/types';

export type { InsightsMediaKind, InsightsErrorCategory };

export const METRICS_STATUSES = ['active', 'paused', 'completed', 'expired_uncollected', 'failed'] as const;
/**
 * active: checkpoints ahead; paused: token/permission/account problem (resumes
 * after a reconnection); completed: every checkpoint ended, at least one
 * collected; expired_uncollected: ended with nothing collected; failed: a
 * permanent condition (the media is gone).
 */
export type MetricsStatus = (typeof METRICS_STATUSES)[number];

export const PAUSE_REASONS = ['missing_permission', 'token_invalid', 'account_disconnected', 'account_changed'] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

export const CHECKPOINT_STATUSES = ['pending', 'collected', 'insufficient_audience', 'missed', 'failed'] as const;
/**
 * pending: not ended (waiting for its time or a retry); collected: a snapshot
 * exists; insufficient_audience: the platform has no numbers yet (not an
 * error); missed: its window ended without a collection (late, paused, past
 * the story's 24 h); failed: its retries ran out, or the failure was permanent.
 */
export type CheckpointStatus = (typeof CHECKPOINT_STATUSES)[number];

export type CheckpointState = {
  status: CheckpointStatus;
  /** Calls made for this checkpoint (a rate-limit deferral is not one). */
  attempts: number;
  /** Times it was put off because of the platform's rate limit. */
  deferrals: number;
  /** Our category of its last failure. */
  error: InsightsErrorCategory | null;
  /** When it ended (null while pending). */
  at: string | null;
};

/** Checkpoint name → its state (absent: pending, never tried). */
export type CheckpointMap = Record<string, CheckpointState>;

export type PublicationMetrics = {
  id: string;
  organizationId: string;
  publicationId: string;
  socialAccountId: string;
  platform: Platform;
  mediaKind: InsightsMediaKind;
  mediaId: string;
  externalAccountId: string;
  publishedAt: string;
  source: 'publish' | 'backfill';
  status: MetricsStatus;
  pauseReason: PauseReason | null;
  pausedAt: string | null;
  checkpoints: CheckpointMap;
  nextCheckpoint: string | null;
  nextDueAt: string | null;
  attemptsTotal: number;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  lastPlatformStatus: number | null;
  lastPlatformCode: number | null;
  lastPlatformSubcode: number | null;
  lockedAt: string | null;
  lockToken: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** Everything record_publication_metric_checkpoint() writes to the row (the lock is released). */
export type MetricsState = {
  status: MetricsStatus;
  pauseReason: PauseReason | null;
  pausedAt: string | null;
  checkpoints: CheckpointMap;
  nextCheckpoint: string | null;
  nextDueAt: string | null;
  attemptsTotal: number;
  lastAttemptAt: string | null;
  lastErrorCode: string | null;
  lastPlatformStatus: number | null;
  lastPlatformCode: number | null;
  lastPlatformSubcode: number | null;
  completedAt: string | null;
};

/** Metric name → number, or null when the platform did not return it (never 0 by default). */
export type MetricValues = Record<string, number | null>;

export type SnapshotInput = {
  checkpoint: string;
  dueAt: string;
  collectedAt: string;
  ageSeconds: number;
  apiVersion: string;
  catalogVersion: string;
  requestedMetrics: string[];
  metricValues: MetricValues;
  unsupportedMetrics: string[];
  complete: boolean;
  valuesHash: string;
};

export type MetricSnapshot = SnapshotInput & {
  id: string;
  organizationId: string;
  publicationMetricId: string;
  publicationId: string;
  mediaKind: InsightsMediaKind;
  mediaId: string;
  createdAt: string;
};
