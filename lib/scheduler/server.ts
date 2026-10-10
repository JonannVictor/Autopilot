// The scheduler's wiring on the server: the shared secret of the internal
// endpoint and the real dependencies (the Publishing Engine's own, plus the
// claims and the service-role store). Server only.
//
// Environment (names only, see .env.example):
//   SCHEDULER_SECRET — at least 32 random characters. The same value is in
//   Supabase Vault (autopilot_scheduler_secret), which pg_net sends as
//   "Authorization: Bearer …". Missing: the endpoint answers 503 and runs nothing.

import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { accountReaderOf } from '@/lib/insights/account-collector';
import { insightsReaderOf } from '@/lib/insights/collector';
import { createAccountMetricsDeps, createMetricsDeps } from '@/lib/insights/server';
import { getPublishingDeps } from '@/lib/publishing/server';
import type { PublishingDeps } from '@/lib/publishing/service';
import type { Database } from '@/types/database';
import { claimDuePublications, claimTokenRenewals } from './lock';
import { expireAccounts, loadPublicationInputs, recordRenewalFailure } from './repository';
import type { SchedulerDeps } from './worker';

type Client = SupabaseClient<Database>;

const MIN_SECRET_LENGTH = 32;

/** The configured secret, or null when missing or too short to be safe. */
export function schedulerSecret(): string | null {
  const secret = process.env.SCHEDULER_SECRET?.trim();
  return secret && secret.length >= MIN_SECRET_LENGTH ? secret : null;
}

/** Whether an Authorization header carries the secret (constant time; digests hide the length). */
export function isAuthorizedSchedulerRequest(authorization: string | null, secret: string): boolean {
  if (!authorization?.startsWith('Bearer ')) return false;
  const given = createHash('sha256').update(authorization.slice('Bearer '.length)).digest();
  const expected = createHash('sha256').update(secret).digest();
  return timingSafeEqual(given, expected);
}

function log(event: string, entry: Record<string, unknown>) {
  // One JSON line per event (Vercel logs): ids, counts, codes. Never a token, a URL or a header.
  console.info(`[scheduler] ${event}`, JSON.stringify(entry));
}

/** Real dependencies, or null when publishing is not configured. organizationId: restrict to one organization (tests). */
export function getSchedulerDeps(admin: Client, { organizationId = null }: { organizationId?: string | null } = {}): SchedulerDeps | null {
  const publishing = getPublishingDeps(admin);
  if (!publishing) return null;
  return createSchedulerDeps(admin, publishing, { organizationId });
}

/**
 * The scheduler over the service-role store with given Publishing Engine
 * dependencies (the app's, or a test's). The metrics phase runs when the
 * adapter can read insights (the Instagram adapter; a test's fake may not).
 */
export function createSchedulerDeps(admin: Client, publishing: PublishingDeps, { organizationId = null }: { organizationId?: string | null } = {}): SchedulerDeps {
  const reader = insightsReaderOf(publishing.adapter);
  const accountReader = accountReaderOf(publishing.adapter);
  return {
    publishing,
    claimDue: () => claimDuePublications(admin, { organizationId }),
    loadInputs: (publication) => loadPublicationInputs(admin, publication),
    claimRenewals: () => claimTokenRenewals(admin, { organizationId }),
    expireAccounts: () => expireAccounts(admin, { organizationId }),
    recordRenewalFailure: (account, failure) => recordRenewalFailure(admin, account, failure),
    log,
    now: () => new Date(),
    random: Math.random,
    metrics: reader ? createMetricsDeps(admin, reader, publishing.keys, { organizationId }) : null,
    accountMetrics: accountReader ? createAccountMetricsDeps(admin, accountReader, publishing.keys, { organizationId }) : null,
  };
}
