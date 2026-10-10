// Account metrics data access (migration 0026). The signed-in user reads (RLS)
// the collection state and the day rows of their organization. The backend
// (service-role client) claims due accounts, records runs (only with the lock
// token of its claim) and releases them.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Platform } from '@/lib/publishing/types';
import type { Database, Json, Tables } from '@/types/database';
import {
  ACCOUNT_COLLECTION_STATUSES,
  ACCOUNT_INSIGHT_COLUMNS,
  UNAVAILABLE_REASONS,
  type AccountInsightColumn,
  type AccountMetricSnapshot,
  type AccountMetricsCollection,
  type AccountMetricsStatusView,
  type AccountRunState,
  type AccountSnapshotWrite,
  type MetricBreakdowns,
  type UnavailableReason,
} from './account-types';
import { PAUSE_REASONS, type PauseReason } from './types';

type Client = SupabaseClient<Database>;
type CollectionRow = Tables<'account_metric_collections'>;
type SnapshotRow = Tables<'account_metric_snapshots'>;

function interval(ms: number): string {
  return `${Math.max(0, Math.round(ms))} milliseconds`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pauseReasonOf(value: string | null): PauseReason | null {
  return (PAUSE_REASONS as readonly string[]).includes(value ?? '') ? (value as PauseReason) : null;
}

export function toAccountMetricsCollection(row: CollectionRow): AccountMetricsCollection {
  return {
    id: row.id,
    organizationId: row.organization_id,
    socialAccountId: row.social_account_id,
    platform: row.platform as Platform,
    externalAccountId: row.external_account_id,
    status: (ACCOUNT_COLLECTION_STATUSES as readonly string[]).includes(row.status) ? (row.status as AccountMetricsCollection['status']) : 'paused',
    pauseReason: pauseReasonOf(row.pause_reason),
    pausedAt: row.paused_at,
    nextDueAt: row.next_due_at,
    runDate: row.run_date,
    runAttempts: row.run_attempts,
    runDeferrals: row.run_deferrals,
    lastRunDate: row.last_run_date,
    lastCollectedAt: row.last_collected_at,
    lastAttemptAt: row.last_attempt_at,
    lastErrorCode: row.last_error_code,
    lastPlatformStatus: row.last_platform_status,
    lastPlatformCode: row.last_platform_code,
    lastPlatformSubcode: row.last_platform_subcode,
    lockedAt: row.locked_at,
    lockToken: row.lock_token,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function breakdownsOf(json: Json): MetricBreakdowns {
  const out: MetricBreakdowns = {};
  if (!isRecord(json)) return out;
  for (const [metric, groups] of Object.entries(json)) {
    if (!isRecord(groups)) continue;
    out[metric] = {};
    for (const [breakdown, keys] of Object.entries(groups)) {
      if (!isRecord(keys)) continue;
      out[metric][breakdown] = Object.fromEntries(Object.entries(keys).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
    }
  }
  return out;
}

function unavailableOf(json: Json): Record<string, UnavailableReason> {
  if (!isRecord(json)) return {};
  return Object.fromEntries(
    Object.entries(json).filter((entry): entry is [string, UnavailableReason] => (UNAVAILABLE_REASONS as readonly unknown[]).includes(entry[1])),
  );
}

export function toAccountSnapshot(row: SnapshotRow): AccountMetricSnapshot {
  const values = Object.fromEntries(ACCOUNT_INSIGHT_COLUMNS.map((column) => [column, row[column]])) as Record<AccountInsightColumn, number | null>;
  return {
    id: row.id,
    organizationId: row.organization_id,
    socialAccountId: row.social_account_id,
    externalAccountId: row.external_account_id,
    metricDate: row.metric_date,
    timeZone: row.timezone,
    collectedAt: row.collected_at,
    counts: row.counts_collected_at
      ? { collectedAt: row.counts_collected_at, followersCount: row.followers_count, followsCount: row.follows_count, mediaCount: row.media_count }
      : null,
    insights:
      row.insights_collected_at && row.insights_since && row.insights_until
        ? {
            collectedAt: row.insights_collected_at,
            since: row.insights_since,
            until: row.insights_until,
            values,
            breakdowns: breakdownsOf(row.breakdowns),
            unavailable: unavailableOf(row.unavailable_metrics),
          }
        : null,
    apiVersion: row.api_version,
    catalogVersion: row.catalog_version,
    extra: isRecord(row.extra) ? (Object.fromEntries(Object.entries(row.extra).filter((entry) => typeof entry[1] === 'string')) as Record<string, string>) : {},
    valuesHash: row.values_hash,
    settled: row.settled,
    settledAt: row.settled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// -----------------------------------------------------------------------------
// Reads (as the user, RLS; the backend uses them too)
// -----------------------------------------------------------------------------

export async function getAccountMetricsCollection(client: Client, organizationId: string, socialAccountId: string): Promise<AccountMetricsCollection | null> {
  const { data, error } = await client
    .from('account_metric_collections')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('social_account_id', socialAccountId)
    .maybeSingle();
  if (error) throw error;
  return data ? toAccountMetricsCollection(data) : null;
}

/** What /settings shows (null: the account has no collection). */
export function accountMetricsStatusView(collection: AccountMetricsCollection | null): AccountMetricsStatusView | null {
  if (!collection) return null;
  return { state: collection.status, lastCollectedAt: collection.lastCollectedAt, pauseReason: collection.pauseReason };
}

/** Day rows of an account between two local days (inclusive), oldest first. */
export async function listAccountSnapshots(
  client: Client,
  { organizationId, socialAccountId, from, to }: { organizationId: string; socialAccountId: string; from: string; to: string },
): Promise<AccountMetricSnapshot[]> {
  const { data, error } = await client
    .from('account_metric_snapshots')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('social_account_id', socialAccountId)
    .gte('metric_date', from)
    .lte('metric_date', to)
    .order('metric_date', { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toAccountSnapshot);
}

// -----------------------------------------------------------------------------
// The worker (backend: service-role client)
// -----------------------------------------------------------------------------

export type ClaimAccountMetricsOptions = {
  limit: number;
  staleAfterMs: number;
  requiredPermission: string;
  /** Only this organization (tests); null: every organization (the scheduler). */
  organizationId?: string | null;
};

/** Takes the due accounts (resuming the reconnected ones), each for this caller only, with a fresh lock token. */
export async function claimDueAccountMetrics(admin: Client, options: ClaimAccountMetricsOptions): Promise<AccountMetricsCollection[]> {
  const { data, error } = await admin.rpc('claim_due_account_metrics', {
    p_limit: options.limit,
    p_stale_after: interval(options.staleAfterMs),
    p_required_permission: options.requiredPermission,
    ...(options.organizationId ? { p_organization_id: options.organizationId } : {}),
  });
  if (error) throw error;
  return (data ?? []).map(toAccountMetricsCollection);
}

export type HeldAccountMetrics = Pick<AccountMetricsCollection, 'id' | 'lockToken'>;

function snapshotPayload(write: AccountSnapshotWrite) {
  return {
    metric_date: write.metricDate,
    timezone: write.timeZone,
    collected_at: write.collectedAt,
    api_version: write.apiVersion,
    catalog_version: write.catalogVersion,
    values_hash: write.valuesHash,
    extra: write.extra,
    counts: write.counts
      ? {
          collected_at: write.counts.collectedAt,
          followers_count: write.counts.followersCount,
          follows_count: write.counts.followsCount,
          media_count: write.counts.mediaCount,
        }
      : null,
    insights: write.insights
      ? {
          collected_at: write.insights.collectedAt,
          since: write.insights.since,
          until: write.insights.until,
          values: write.insights.values,
          breakdowns: write.insights.breakdowns,
          unavailable_metrics: write.insights.unavailable,
        }
      : null,
  };
}

/**
 * Writes the new state and the day rows in one transaction, only while this
 * claim still holds the row. A part already filled is skipped (fill-once).
 * false: the lock was lost, nothing written.
 */
export async function recordAccountMetricRun(admin: Client, held: HeldAccountMetrics, state: AccountRunState, snapshots: AccountSnapshotWrite[]): Promise<boolean> {
  if (!held.lockToken) return false;
  const { data, error } = await admin.rpc('record_account_metric_run', {
    p_id: held.id,
    p_lock_token: held.lockToken,
    p_state: {
      status: state.status,
      pause_reason: state.pauseReason,
      paused_at: state.pausedAt,
      next_due_at: state.nextDueAt,
      run_date: state.runDate,
      run_attempts: state.runAttempts,
      run_deferrals: state.runDeferrals,
      last_run_date: state.lastRunDate,
      last_collected_at: state.lastCollectedAt,
      last_attempt_at: state.lastAttemptAt,
      last_error_code: state.lastErrorCode,
      last_platform_status: state.lastPlatformStatus,
      last_platform_code: state.lastPlatformCode,
      last_platform_subcode: state.lastPlatformSubcode,
    },
    p_snapshots: snapshots.map(snapshotPayload) as unknown as Json,
  });
  if (error) throw error;
  return data === true;
}

/** Gives a claimed account back untouched (it stays due for the next tick). */
export async function releaseAccountMetrics(admin: Client, held: HeldAccountMetrics): Promise<void> {
  if (!held.lockToken) return;
  const { error } = await admin.from('account_metric_collections').update({ locked_at: null, lock_token: null }).eq('id', held.id).eq('lock_token', held.lockToken);
  if (error) throw error;
}
