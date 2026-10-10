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
import { getOrganizationSettings } from '@/lib/settings/repository';
import type { AccountInsightsReader, AccountMetricsDeps } from './account-collector';
import { ACCOUNT_METRICS_POLICY } from './account-policy';
import { claimDueAccountMetrics, listAccountSnapshots, recordAccountMetricRun, releaseAccountMetrics } from './account-repository';
import type { InsightsReader, MetricsDeps } from './collector';
import { METRICS_POLICY } from './policy';
import { claimDueMetrics, pauseAccountMetrics, recordMetricCheckpoint, releaseMetrics } from './repository';

type Client = SupabaseClient<Database>;

function log(event: string, entry: Record<string, unknown>) {
  // One JSON line per collection (Vercel logs): ids, categories, Meta's numbers. Never a token, a URL, a header or a message.
  console.info(`[metrics] ${event}`, JSON.stringify(entry));
}

async function flagNeedsReauth(admin: Client, account: { id: string; organizationId: string }) {
  await updateAccount(
    admin,
    { socialAccountId: account.id, organizationId: account.organizationId },
    { status: 'needs_reauth', lastError: { code: 'token_expired', message: publishingErrorMessage('token_expired') } },
  ).catch((error: unknown) => console.error('[metrics] could not flag the account', error instanceof Error ? error.message : 'unknown'));
}

async function readToken(admin: Client, account: { id: string; organizationId: string }, keys: PublishingKeys) {
  const owner = { socialAccountId: account.id, organizationId: account.organizationId };
  const stored = await loadToken(admin, owner);
  if (!stored) throw new Error('No stored token');
  return decryptToken(stored, owner, keys);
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
    loadToken: (account) => readToken(admin, account, keys),
    record: (row, state, snapshot) => recordMetricCheckpoint(admin, row, state, snapshot),
    release: (row) => releaseMetrics(admin, row),
    pauseAccount: (row, reason) => pauseAccountMetrics(admin, { socialAccountId: row.socialAccountId, organizationId: row.organizationId }, reason, new Date()),
    flagAccount: (account) => flagNeedsReauth(admin, account),
    log,
    now: () => new Date(),
    random: Math.random,
  };
}

/** The account metrics collection (Etapa 4.3) over the service-role store. organizationId: restrict to one organization (tests). */
export function createAccountMetricsDeps(
  admin: Client,
  reader: AccountInsightsReader,
  keys: PublishingKeys,
  { organizationId = null }: { organizationId?: string | null } = {},
): AccountMetricsDeps {
  return {
    reader,
    claim: () =>
      claimDueAccountMetrics(admin, {
        limit: ACCOUNT_METRICS_POLICY.claimLimit,
        staleAfterMs: ACCOUNT_METRICS_POLICY.staleAfterMs,
        requiredPermission: INSIGHTS_PERMISSION,
        organizationId,
      }),
    loadTimeZone: async (row) => (await getOrganizationSettings(admin, row.organizationId)).timeZone,
    loadAccount: (row) => getSocialAccount(admin, row.organizationId, row.platform),
    loadToken: (account) => readToken(admin, account, keys),
    loadDays: (row, from, to) => listAccountSnapshots(admin, { organizationId: row.organizationId, socialAccountId: row.socialAccountId, from, to }),
    record: (row, state, snapshots) => recordAccountMetricRun(admin, row, state, snapshots),
    release: (row) => releaseAccountMetrics(admin, row),
    flagAccount: (account) => flagNeedsReauth(admin, account),
    log,
    now: () => new Date(),
    random: Math.random,
  };
}
