// Scheduler data access (migration 0020). The signed-in user reads (RLS): the
// organization's time zone. The backend (service-role client) writes:
// scheduling (public.schedule_publication), cancelling, the inputs of a
// claimed publication, expired connections and failed renewals — always after
// the route or the worker checked who may do it.

import type { SupabaseClient } from '@supabase/supabase-js';
import { getContentItem } from '@/lib/content/repository';
import type { ContentItem } from '@/lib/content/types';
import { listContentCreatives } from '@/lib/creative/repository';
import type { Creative } from '@/lib/creative/types';
import { publishingErrorMessage } from '@/lib/publishing/errors';
import { getSocialAccount, publicationRuleError, toPublication, updateAccount, type ReserveInput } from '@/lib/publishing/repository';
import type { Publication, SocialAccount } from '@/lib/publishing/types';
import type { Database } from '@/types/database';
import { resolveTimeZone } from './validation';

type Client = SupabaseClient<Database>;

/** The organization's time zone (default when the row or the value is missing). */
export async function getOrganizationTimeZone(client: Client, organizationId: string): Promise<string> {
  const { data, error } = await client.from('organization_settings').select('timezone').eq('organization_id', organizationId).maybeSingle();
  if (error) throw error;
  return resolveTimeZone(data?.timezone);
}

/**
 * Schedules (or moves to a new time) the publication of a content. Returns
 * null while an attempt runs or when it was already published. The database
 * checks readiness again (trigger of 0019/0020).
 */
export async function schedulePublication(admin: Client, input: ReserveInput & { scheduledFor: Date }): Promise<Publication | null> {
  const { data, error } = await admin.rpc('schedule_publication', {
    p_organization_id: input.organizationId,
    p_content_id: input.contentId,
    p_creative_id: input.creativeId,
    p_social_account_id: input.socialAccountId,
    p_platform: input.platform,
    p_format: input.format,
    p_requested_by: input.requestedBy,
    p_scheduled_for: input.scheduledFor.toISOString(),
  });
  if (error) throw publicationRuleError(error) ?? error;
  const row = (data ?? [])[0];
  return row ? toPublication(row) : null;
}

/** Statuses a user can still cancel: nothing is being published. */
export const CANCELLABLE_STATUSES = ['scheduled', 'pending', 'failed'] as const;

/** Cancels a publication that has not started (null: it started, ended or does not exist). */
export async function cancelPublication(admin: Client, organizationId: string, publicationId: string, now = new Date()): Promise<Publication | null> {
  const { data, error } = await admin
    .from('publications')
    .update({ status: 'cancelled', completed_at: now.toISOString(), next_retry_at: null, locked_at: null, lock_token: null })
    .eq('id', publicationId)
    .eq('organization_id', organizationId)
    .in('status', [...CANCELLABLE_STATUSES])
    .select('*')
    .maybeSingle();
  if (error) throw error;
  return data ? toPublication(data) : null;
}

/** What the worker needs to check a claimed publication again (read as the backend). */
export async function loadPublicationInputs(
  admin: Client,
  publication: Publication,
): Promise<{ item: ContentItem | null; creatives: Creative[]; account: SocialAccount | null }> {
  const [item, creatives, account] = await Promise.all([
    getContentItem(admin, publication.organizationId, publication.contentId),
    listContentCreatives(admin, publication.organizationId, publication.contentId),
    getSocialAccount(admin, publication.organizationId, publication.platform),
  ]);
  return { item, creatives, account };
}

/** Connected accounts whose token already expired: a new connection is needed. Returns how many. */
export async function expireAccounts(admin: Client, { now = new Date(), organizationId = null }: { now?: Date; organizationId?: string | null } = {}): Promise<number> {
  let query = admin
    .from('social_accounts')
    .update({ status: 'needs_reauth', last_error_code: 'token_expired', last_error_message: publishingErrorMessage('token_expired') })
    .eq('status', 'connected')
    .lte('expires_at', now.toISOString());
  if (organizationId) query = query.eq('organization_id', organizationId);
  const { data, error } = await query.select('id');
  if (error) throw error;
  return data?.length ?? 0;
}

/**
 * A transient renewal failure: counted; when the token is about to expire
 * (giveUp), the account asks for a new connection.
 */
export async function recordRenewalFailure(admin: Client, account: SocialAccount, { failures, giveUp }: { failures: number; giveUp: boolean }): Promise<SocialAccount> {
  return updateAccount(
    admin,
    { socialAccountId: account.id, organizationId: account.organizationId },
    giveUp
      ? { tokenRefreshFailures: failures, status: 'needs_reauth', lastError: { code: 'token_expired', message: publishingErrorMessage('token_expired') } }
      : { tokenRefreshFailures: failures },
  );
}
