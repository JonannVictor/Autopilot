// Metrics collection data access (migration 0023). The signed-in user reads
// (RLS) the collection state and the snapshots of their organization. The
// backend (service-role client) claims due rows, records checkpoints (only
// with the lock token of its claim), releases and pauses rows, and backfills.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Platform } from '@/lib/publishing/types';
import type { Database, Json, Tables } from '@/types/database';
import {
  CHECKPOINT_STATUSES,
  METRICS_STATUSES,
  PAUSE_REASONS,
  type CheckpointMap,
  type CheckpointState,
  type InsightsErrorCategory,
  type MetricSnapshot,
  type MetricsState,
  type MetricValues,
  type PauseReason,
  type PublicationMetrics,
  type SnapshotInput,
} from './types';

type Client = SupabaseClient<Database>;
type MetricsRow = Tables<'publication_metrics'>;
type SnapshotRow = Tables<'publication_metric_snapshots'>;

/** A Postgres interval from milliseconds. */
function interval(ms: number): string {
  return `${Math.max(0, Math.round(ms))} milliseconds`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** The checkpoints column, keeping only well-formed entries. */
export function parseCheckpoints(json: unknown): CheckpointMap {
  if (!isRecord(json)) return {};
  const map: CheckpointMap = {};
  for (const [name, value] of Object.entries(json)) {
    if (!/^[a-z0-9_]{1,16}$/.test(name) || !isRecord(value)) continue;
    const status = (CHECKPOINT_STATUSES as readonly string[]).includes(value.status as string) ? (value.status as CheckpointState['status']) : null;
    if (!status) continue;
    map[name] = {
      status,
      attempts: count(value.attempts),
      deferrals: count(value.deferrals),
      error: typeof value.error === 'string' ? (value.error as InsightsErrorCategory) : null,
      at: typeof value.at === 'string' ? value.at : null,
    };
  }
  return map;
}

export function toPublicationMetrics(row: MetricsRow): PublicationMetrics {
  return {
    id: row.id,
    organizationId: row.organization_id,
    publicationId: row.publication_id,
    socialAccountId: row.social_account_id,
    platform: row.platform as Platform,
    mediaKind: row.media_kind === 'story' ? 'story' : 'feed',
    mediaId: row.media_id,
    externalAccountId: row.external_account_id,
    publishedAt: row.published_at,
    source: row.source === 'backfill' ? 'backfill' : 'publish',
    status: (METRICS_STATUSES as readonly string[]).includes(row.status) ? (row.status as PublicationMetrics['status']) : 'failed',
    pauseReason: (PAUSE_REASONS as readonly string[]).includes(row.pause_reason ?? '') ? (row.pause_reason as PauseReason) : null,
    pausedAt: row.paused_at,
    checkpoints: parseCheckpoints(row.checkpoints),
    nextCheckpoint: row.next_checkpoint,
    nextDueAt: row.next_due_at,
    attemptsTotal: row.attempts_total,
    lastAttemptAt: row.last_attempt_at,
    lastErrorCode: row.last_error_code,
    lastPlatformStatus: row.last_platform_status,
    lastPlatformCode: row.last_platform_code,
    lastPlatformSubcode: row.last_platform_subcode,
    lockedAt: row.locked_at,
    lockToken: row.lock_token,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function metricValuesOf(json: Json): MetricValues {
  if (!isRecord(json)) return {};
  return Object.fromEntries(Object.entries(json).map(([key, value]) => [key, typeof value === 'number' ? value : null]));
}

export function toSnapshot(row: SnapshotRow): MetricSnapshot {
  return {
    id: row.id,
    organizationId: row.organization_id,
    publicationMetricId: row.publication_metric_id,
    publicationId: row.publication_id,
    checkpoint: row.checkpoint,
    mediaKind: row.media_kind === 'story' ? 'story' : 'feed',
    mediaId: row.media_id,
    dueAt: row.due_at,
    collectedAt: row.collected_at,
    ageSeconds: row.age_seconds,
    apiVersion: row.api_version,
    catalogVersion: row.catalog_version,
    requestedMetrics: row.requested_metrics,
    metricValues: metricValuesOf(row.metric_values),
    unsupportedMetrics: row.unsupported_metrics,
    complete: row.complete,
    valuesHash: row.values_hash,
    createdAt: row.created_at,
  };
}

// -----------------------------------------------------------------------------
// Reads (as the user, RLS; the backend uses them too)
// -----------------------------------------------------------------------------

export async function getPublicationMetrics(client: Client, organizationId: string, publicationId: string): Promise<PublicationMetrics | null> {
  const { data, error } = await client.from('publication_metrics').select('*').eq('organization_id', organizationId).eq('publication_id', publicationId).maybeSingle();
  if (error) throw error;
  return data ? toPublicationMetrics(data) : null;
}

/** Snapshots of a publication, oldest first. */
export async function listMetricSnapshots(client: Client, organizationId: string, publicationId: string): Promise<MetricSnapshot[]> {
  const { data, error } = await client
    .from('publication_metric_snapshots')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('publication_id', publicationId)
    .order('collected_at', { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toSnapshot);
}

// -----------------------------------------------------------------------------
// The worker (backend: service-role client)
// -----------------------------------------------------------------------------

export type ClaimMetricsOptions = {
  limit: number;
  staleAfterMs: number;
  requiredPermission: string;
  horizonMs: { feed: number; story: number };
  /** Only this organization (tests); null: every organization (the scheduler). */
  organizationId?: string | null;
};

/** Takes the due rows (and the paused ones to close), each for this caller only, with a fresh lock token. */
export async function claimDueMetrics(admin: Client, options: ClaimMetricsOptions): Promise<PublicationMetrics[]> {
  const { data, error } = await admin.rpc('claim_due_publication_metrics', {
    p_limit: options.limit,
    p_stale_after: interval(options.staleAfterMs),
    p_required_permission: options.requiredPermission,
    p_story_horizon: interval(options.horizonMs.story),
    p_feed_horizon: interval(options.horizonMs.feed),
    ...(options.organizationId ? { p_organization_id: options.organizationId } : {}),
  });
  if (error) throw error;
  return (data ?? []).map(toPublicationMetrics);
}

/** The held row: its id and the lock token of the claim. */
export type HeldMetrics = Pick<PublicationMetrics, 'id' | 'lockToken'>;

/**
 * Writes the new state (and the snapshot, if any) in one transaction, only
 * while this claim still holds the row. false: the lock was lost, nothing written.
 */
export async function recordMetricCheckpoint(admin: Client, held: HeldMetrics, state: MetricsState, snapshot: SnapshotInput | null): Promise<boolean> {
  if (!held.lockToken) return false;
  const { data, error } = await admin.rpc('record_publication_metric_checkpoint', {
    p_id: held.id,
    p_lock_token: held.lockToken,
    p_state: {
      status: state.status,
      pause_reason: state.pauseReason,
      paused_at: state.pausedAt,
      checkpoints: state.checkpoints as unknown as Json,
      next_checkpoint: state.nextCheckpoint,
      next_due_at: state.nextDueAt,
      attempts_total: state.attemptsTotal,
      last_attempt_at: state.lastAttemptAt,
      last_error_code: state.lastErrorCode,
      last_platform_status: state.lastPlatformStatus,
      last_platform_code: state.lastPlatformCode,
      last_platform_subcode: state.lastPlatformSubcode,
      completed_at: state.completedAt,
    },
    ...(snapshot
      ? {
          p_snapshot: {
            checkpoint: snapshot.checkpoint,
            due_at: snapshot.dueAt,
            collected_at: snapshot.collectedAt,
            age_seconds: snapshot.ageSeconds,
            api_version: snapshot.apiVersion,
            catalog_version: snapshot.catalogVersion,
            requested_metrics: snapshot.requestedMetrics,
            metric_values: snapshot.metricValues,
            unsupported_metrics: snapshot.unsupportedMetrics,
            complete: snapshot.complete,
            values_hash: snapshot.valuesHash,
          },
        }
      : {}),
  });
  if (error) throw error;
  return data === true;
}

/** Gives a claimed row back untouched (it stays due for the next tick). */
export async function releaseMetrics(admin: Client, held: HeldMetrics): Promise<void> {
  if (!held.lockToken) return;
  const { error } = await admin.from('publication_metrics').update({ locked_at: null, lock_token: null }).eq('id', held.id).eq('lock_token', held.lockToken);
  if (error) throw error;
}

/**
 * Pauses the active collections of an account (token or permission): they
 * resume after a reconnection or a successful verification (the claim checks).
 * Returns how many were paused.
 */
export async function pauseAccountMetrics(
  admin: Client,
  account: { socialAccountId: string; organizationId: string },
  reason: PauseReason,
  now: Date,
): Promise<number> {
  const { data, error } = await admin
    .from('publication_metrics')
    .update({ status: 'paused', pause_reason: reason, paused_at: now.toISOString(), last_error_code: reason, locked_at: null, lock_token: null })
    .eq('social_account_id', account.socialAccountId)
    .eq('organization_id', account.organizationId)
    .eq('status', 'active')
    .select('id');
  if (error) throw error;
  return data?.length ?? 0;
}

/** Creates the missing rows of published publications (bounded; no platform call). Returns how many. */
export async function backfillMetrics(admin: Client, { limit, organizationId = null }: { limit: number; organizationId?: string | null }): Promise<number> {
  const { data, error } = await admin.rpc('backfill_publication_metrics', {
    p_limit: limit,
    ...(organizationId ? { p_organization_id: organizationId } : {}),
  });
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}
