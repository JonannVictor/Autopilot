// The metrics collection's wiring on the server: the service-role store, the
// encrypted tokens of the Publishing Engine and the platform adapter (the
// app's Instagram adapter, or a test's fake). Server only.

import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { decryptToken, type PublishingKeys } from '@/lib/publishing/crypto';
import { publishingErrorMessage } from '@/lib/publishing/errors';
import { getSocialAccount, loadToken, updateAccount } from '@/lib/publishing/repository';
import type { Database } from '@/types/database';
import type { InsightsReader, MetricsDeps } from './collector';
import { METRICS_POLICY } from './policy';
import { claimDueMetrics, pauseAccountMetrics, recordMetricCheckpoint, releaseMetrics } from './repository';

type Client = SupabaseClient<Database>;

function log(event: string, entry: Record<string, unknown>) {
  // One JSON line per collection (Vercel logs): ids, categories, Meta's numbers. Never a token, a URL or a message.
  console.info(`[metrics] ${event}`, JSON.stringify(entry));
}

/** The collection over the service-role store. organizationId: restrict to one organization (tests). */
export function createMetricsDeps(
  admin: Client,
  reader: InsightsReader,
  keys: PublishingKeys,
  { organizationId = null }: { organizationId?: string | null } = {},
): MetricsDeps {
  return {
    reader,
    claim: () =>
      claimDueMetrics(admin, {
        limit: METRICS_POLICY.claimLimit,
        staleAfterMs: METRICS_POLICY.staleAfterMs,
        requiredPermission: INSIGHTS_PERMISSION,
        horizonMs: METRICS_POLICY.horizonMs,
        organizationId,
      }),
    loadAccount: (row) => getSocialAccount(admin, row.organizationId, row.platform),
    loadToken: async (account) => {
      const owner = { socialAccountId: account.id, organizationId: account.organizationId };
      const stored = await loadToken(admin, owner);
      if (!stored) throw new Error('No stored token');
      return decryptToken(stored, owner, keys);
    },
    record: (row, state, snapshot) => recordMetricCheckpoint(admin, row, state, snapshot),
    release: (row) => releaseMetrics(admin, row),
    pauseAccount: (row, reason) => pauseAccountMetrics(admin, { socialAccountId: row.socialAccountId, organizationId: row.organizationId }, reason, new Date()),
    flagAccount: async (account) => {
      await updateAccount(
        admin,
        { socialAccountId: account.id, organizationId: account.organizationId },
        { status: 'needs_reauth', lastError: { code: 'token_expired', message: publishingErrorMessage('token_expired') } },
      ).catch((error: unknown) => console.error('[metrics] could not flag the account', error instanceof Error ? error.message : 'unknown'));
    },
    log,
    now: () => new Date(),
    random: Math.random,
  };
}
