// Atomic claims (migration 0020), backend only (service-role client). The
// database decides who works on what: each due publication and each account to
// renew is taken by exactly one caller (FOR UPDATE SKIP LOCKED). A claimed
// publication carries a fresh lock token; only the attempt holding it may
// record progress (lib/publishing/repository.ts), so a worker whose lock went
// stale and was taken over can no longer write.

import type { SupabaseClient } from '@supabase/supabase-js';
import { toPublication, toSocialAccount } from '@/lib/publishing/repository';
import type { SocialAccount } from '@/lib/publishing/types';
import type { Database, Tables } from '@/types/database';
import { SCHEDULER_POLICY, type ClaimedFrom, type ClaimedPublication } from './types';

type Client = SupabaseClient<Database>;

/** A Postgres interval from milliseconds. */
export function interval(ms: number): string {
  return `${Math.max(0, Math.round(ms))} milliseconds`;
}

const CLAIMED_FROM: readonly ClaimedFrom[] = ['scheduled', 'pending', 'publishing'];

export type ClaimOptions = {
  limit?: number;
  /** Only this organization (tests); null: every organization (the scheduler). */
  organizationId?: string | null;
};

/** Takes the due publications (scheduled, waiting retries, stale attempts), each for this caller only. */
export async function claimDuePublications(admin: Client, { limit = SCHEDULER_POLICY.claimLimit, organizationId = null }: ClaimOptions = {}): Promise<ClaimedPublication[]> {
  const { data, error } = await admin.rpc('claim_due_publications', {
    p_limit: limit,
    p_stale_after: interval(SCHEDULER_POLICY.staleAfterMs),
    p_max_late: interval(SCHEDULER_POLICY.maxLateMs),
    ...(organizationId ? { p_organization_id: organizationId } : {}),
  });
  if (error) throw error;
  return (data ?? []).flatMap((row) => {
    const claimedFrom = CLAIMED_FROM.find((state) => state === row.claimed_from);
    if (!claimedFrom || !row.publication || typeof row.publication !== 'object') return [];
    return [{ publication: toPublication(row.publication as unknown as Tables<'publications'>), claimedFrom }];
  });
}

/** Takes the connected accounts whose token should be renewed now (marked as tried). */
export async function claimTokenRenewals(admin: Client, { limit = SCHEDULER_POLICY.renewalLimit, organizationId = null }: ClaimOptions = {}): Promise<SocialAccount[]> {
  const { data, error } = await admin.rpc('claim_token_refresh', {
    p_window: interval(SCHEDULER_POLICY.renewalWindowMs),
    p_min_age: interval(SCHEDULER_POLICY.renewalMinAgeMs),
    p_retry_after: interval(SCHEDULER_POLICY.renewalRetryMs),
    p_limit: limit,
    ...(organizationId ? { p_organization_id: organizationId } : {}),
  });
  if (error) throw error;
  return (data ?? []).map(toSocialAccount);
}
