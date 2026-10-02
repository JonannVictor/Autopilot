// Publishing data access (migration 0019). Two kinds of callers, like the
// creative repository:
//  - the signed-in user (client with the session, RLS): reads the connection
//    status and the publications of their organization. Users have no write
//    grant on these tables and no access at all to the tokens;
//  - the backend (service-role client, server-only): connecting, verifying
//    and disconnecting accounts, the encrypted tokens, reserving a publication
//    and recording its progress — always after the route checked the user, the
//    organization and the role with the user's own client. The database checks
//    the publication rules again (trigger private.enforce_publication_rules).

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Tables } from '@/types/database';
import type { EncryptedToken, TokenOwner } from './crypto';
import { PublishingError } from './errors';
import {
  PUBLICATION_FORMATS,
  PUBLICATION_STATUSES,
  SOCIAL_ACCOUNT_STATUSES,
  type AccountProfile,
  type Platform,
  type Publication,
  type PublicationFormat,
  type PublicationStatus,
  type SocialAccount,
  type SocialAccountStatus,
} from './types';

type Client = SupabaseClient<Database>;

const ACCOUNT_COLUMNS =
  'id, organization_id, platform, external_account_id, account_name, account_type, status, permissions, connected_at, connected_by, expires_at, last_verified_at, last_error_code, last_error_message, updated_at';
const PUBLICATION_COLUMNS =
  'id, organization_id, content_id, creative_id, social_account_id, platform, format, status, scheduled_for, started_at, completed_at, container_id, media_id, permalink, account_name, external_account_id, attempts, last_error_code, last_error_message, locked_at, requested_by, created_at, updated_at';

type AccountRow = Omit<Tables<'social_accounts'>, 'created_at'>;
type PublicationRow = Tables<'publications'>;

export function toSocialAccount(row: AccountRow): SocialAccount {
  return {
    id: row.id,
    organizationId: row.organization_id,
    platform: row.platform as Platform,
    externalAccountId: row.external_account_id,
    accountName: row.account_name,
    accountType: row.account_type,
    status: (SOCIAL_ACCOUNT_STATUSES as readonly string[]).includes(row.status) ? (row.status as SocialAccountStatus) : 'needs_reauth',
    permissions: row.permissions,
    connectedAt: row.connected_at,
    connectedBy: row.connected_by,
    expiresAt: row.expires_at,
    lastVerifiedAt: row.last_verified_at,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    updatedAt: row.updated_at,
  };
}

export function toPublication(row: PublicationRow): Publication {
  return {
    id: row.id,
    organizationId: row.organization_id,
    contentId: row.content_id,
    creativeId: row.creative_id,
    socialAccountId: row.social_account_id,
    platform: row.platform as Platform,
    format: (PUBLICATION_FORMATS as readonly string[]).includes(row.format) ? (row.format as PublicationFormat) : 'feed_image',
    status: (PUBLICATION_STATUSES as readonly string[]).includes(row.status) ? (row.status as PublicationStatus) : 'failed',
    scheduledFor: row.scheduled_for,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    containerId: row.container_id,
    mediaId: row.media_id,
    permalink: row.permalink,
    accountName: row.account_name,
    externalAccountId: row.external_account_id,
    attempts: row.attempts,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    lockedAt: row.locked_at,
    requestedBy: row.requested_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// -----------------------------------------------------------------------------
// Reads (as the user, RLS; the backend uses them too)
// -----------------------------------------------------------------------------

export async function getSocialAccount(client: Client, organizationId: string, platform: Platform = 'instagram'): Promise<SocialAccount | null> {
  const { data, error } = await client
    .from('social_accounts')
    .select(ACCOUNT_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('platform', platform)
    .maybeSingle();
  if (error) throw error;
  return data ? toSocialAccount(data) : null;
}

/** The live (not cancelled) publication of each content, by content id. */
export async function listPublicationsByContent(client: Client, organizationId: string, { limit = 1000 } = {}): Promise<Map<string, Publication>> {
  const { data, error } = await client
    .from('publications')
    .select(PUBLICATION_COLUMNS)
    .eq('organization_id', organizationId)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  const byContent = new Map<string, Publication>();
  for (const row of data ?? []) if (!byContent.has(row.content_id)) byContent.set(row.content_id, toPublication(row));
  return byContent;
}

export async function getPublication(client: Client, organizationId: string, publicationId: string): Promise<Publication | null> {
  const { data, error } = await client.from('publications').select(PUBLICATION_COLUMNS).eq('id', publicationId).eq('organization_id', organizationId).maybeSingle();
  if (error) throw error;
  return data ? toPublication(data) : null;
}

/** The live publication of a content on a platform (at most one: unique index). */
export async function getLivePublication(client: Client, organizationId: string, contentId: string, platform: Platform = 'instagram'): Promise<Publication | null> {
  const { data, error } = await client
    .from('publications')
    .select(PUBLICATION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('content_id', contentId)
    .eq('platform', platform)
    .neq('status', 'cancelled')
    .maybeSingle();
  if (error) throw error;
  return data ? toPublication(data) : null;
}

/** Whether a content has a published publication (it can no longer be reopened). */
export async function hasPublishedPublication(client: Client, organizationId: string, contentId: string): Promise<boolean> {
  const { count, error } = await client
    .from('publications')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('content_id', contentId)
    .eq('status', 'published');
  if (error) throw error;
  return (count ?? 0) > 0;
}

// -----------------------------------------------------------------------------
// Accounts and tokens (backend: service-role client)
// -----------------------------------------------------------------------------

/** Connects (or reconnects) the organization's account: one row per organization and platform. */
export async function saveConnectedAccount(
  admin: Client,
  input: { organizationId: string; platform: Platform; profile: AccountProfile; permissions: string[]; expiresAt: Date | null; connectedBy: string },
  now = new Date(),
): Promise<SocialAccount> {
  const { data, error } = await admin
    .from('social_accounts')
    .upsert(
      {
        organization_id: input.organizationId,
        platform: input.platform,
        external_account_id: input.profile.externalAccountId,
        account_name: input.profile.accountName,
        account_type: input.profile.accountType,
        status: 'connected',
        permissions: input.permissions,
        connected_at: now.toISOString(),
        connected_by: input.connectedBy,
        expires_at: input.expiresAt?.toISOString() ?? null,
        last_verified_at: now.toISOString(),
        last_error_code: null,
        last_error_message: null,
      },
      { onConflict: 'organization_id,platform' },
    )
    .select(ACCOUNT_COLUMNS)
    .single();
  if (error) throw error;
  return toSocialAccount(data);
}

export async function saveToken(admin: Client, owner: TokenOwner, encrypted: EncryptedToken, grant: { issuedAt: Date; expiresAt: Date | null }): Promise<void> {
  const { error } = await admin.from('social_account_tokens').upsert(
    {
      social_account_id: owner.socialAccountId,
      organization_id: owner.organizationId,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      auth_tag: encrypted.authTag,
      key_version: encrypted.keyVersion,
      issued_at: grant.issuedAt.toISOString(),
      expires_at: grant.expiresAt?.toISOString() ?? null,
    },
    { onConflict: 'social_account_id' },
  );
  if (error) throw error;
}

export type StoredToken = EncryptedToken & { issuedAt: string; expiresAt: string | null };

export async function loadToken(admin: Client, owner: TokenOwner): Promise<StoredToken | null> {
  const { data, error } = await admin
    .from('social_account_tokens')
    .select('ciphertext, iv, auth_tag, key_version, issued_at, expires_at')
    .eq('social_account_id', owner.socialAccountId)
    .eq('organization_id', owner.organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { ciphertext: data.ciphertext, iv: data.iv, authTag: data.auth_tag, keyVersion: data.key_version, issuedAt: data.issued_at, expiresAt: data.expires_at };
}

export type AccountUpdate = {
  status?: SocialAccountStatus;
  expiresAt?: Date | null;
  lastVerifiedAt?: Date;
  lastError?: { code: string; message: string } | null;
  profile?: AccountProfile;
};

export async function updateAccount(admin: Client, owner: TokenOwner, update: AccountUpdate): Promise<SocialAccount> {
  const values: Database['public']['Tables']['social_accounts']['Update'] = {};
  if (update.status) values.status = update.status;
  if (update.expiresAt !== undefined) values.expires_at = update.expiresAt?.toISOString() ?? null;
  if (update.lastVerifiedAt) values.last_verified_at = update.lastVerifiedAt.toISOString();
  if (update.lastError !== undefined) {
    values.last_error_code = update.lastError?.code ?? null;
    values.last_error_message = update.lastError?.message.slice(0, 300) ?? null;
  }
  if (update.profile) {
    values.account_name = update.profile.accountName;
    values.account_type = update.profile.accountType;
  }
  const { data, error } = await admin
    .from('social_accounts')
    .update(values)
    .eq('id', owner.socialAccountId)
    .eq('organization_id', owner.organizationId)
    .select(ACCOUNT_COLUMNS)
    .single();
  if (error) throw error;
  return toSocialAccount(data);
}

/** Disconnects: the token is deleted, the row stays (publications keep their history). */
export async function disconnectAccount(admin: Client, organizationId: string, platform: Platform = 'instagram'): Promise<SocialAccount | null> {
  const account = await getSocialAccount(admin, organizationId, platform);
  if (!account) return null;
  const owner = { socialAccountId: account.id, organizationId };
  const { error } = await admin.from('social_account_tokens').delete().eq('social_account_id', owner.socialAccountId).eq('organization_id', organizationId);
  if (error) throw error;
  return updateAccount(admin, owner, { status: 'disconnected', expiresAt: null, lastError: null });
}

// -----------------------------------------------------------------------------
// Publications (backend: service-role client)
// -----------------------------------------------------------------------------

/** Postgres error of the publication rules (trigger hints of migration 0019) as a publishing code. */
export function publicationRuleError(error: unknown): PublishingError | null {
  const hint = (error as { hint?: string } | null)?.hint;
  switch (hint) {
    case 'publication_content_missing':
    case 'publication_creative_missing':
    case 'publication_account_missing':
      return new PublishingError('not_found');
    case 'publication_content_not_approved':
      return new PublishingError('content_not_approved');
    case 'publication_creative_not_approved':
      return new PublishingError('creative_not_approved');
    case 'publication_account_not_connected':
      return new PublishingError('account_disconnected');
    case 'publication_unsupported_format':
    case 'publication_platform_mismatch':
      return new PublishingError('unsupported_format');
    case 'publication_final':
      return new PublishingError('already_published');
    default:
      return null;
  }
}

export type ReserveInput = {
  organizationId: string;
  contentId: string;
  creativeId: string;
  socialAccountId: string;
  platform: Platform;
  format: PublicationFormat;
  requestedBy: string;
};

/**
 * Takes the publication of (content, platform) for one attempt, atomically
 * (public.reserve_publication). Returns null when another attempt is running
 * or the content was already published.
 */
export async function reservePublication(admin: Client, input: ReserveInput): Promise<Publication | null> {
  const { data, error } = await admin.rpc('reserve_publication', {
    p_organization_id: input.organizationId,
    p_content_id: input.contentId,
    p_creative_id: input.creativeId,
    p_social_account_id: input.socialAccountId,
    p_platform: input.platform,
    p_format: input.format,
    p_requested_by: input.requestedBy,
  });
  if (error) throw publicationRuleError(error) ?? error;
  const row = (data ?? [])[0];
  return row ? toPublication(row) : null;
}

/** Saves the container of the running attempt (before the final publish call). */
export async function savePublicationContainer(admin: Client, publicationId: string, containerId: string): Promise<void> {
  const { data, error } = await admin
    .from('publications')
    .update({ container_id: containerId, locked_at: new Date().toISOString() })
    .eq('id', publicationId)
    .eq('status', 'publishing')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new PublishingError('content_changed');
}

export async function completePublication(
  admin: Client,
  publicationId: string,
  done: { containerId: string; mediaId: string | null; permalink: string | null; accountName: string; externalAccountId: string },
  now = new Date(),
): Promise<Publication> {
  const { data, error } = await admin
    .from('publications')
    .update({
      status: 'published',
      container_id: done.containerId,
      media_id: done.mediaId,
      permalink: done.permalink,
      account_name: done.accountName,
      external_account_id: done.externalAccountId,
      completed_at: now.toISOString(),
      locked_at: null,
      last_error_code: null,
      last_error_message: null,
    })
    .eq('id', publicationId)
    .eq('status', 'publishing')
    .select(PUBLICATION_COLUMNS)
    .single();
  if (error) throw error;
  return toPublication(data);
}

export async function failPublication(admin: Client, publicationId: string, failure: { code: string; message: string }, now = new Date()): Promise<void> {
  const { error } = await admin
    .from('publications')
    .update({
      status: 'failed',
      last_error_code: failure.code,
      last_error_message: failure.message.slice(0, 300),
      completed_at: now.toISOString(),
      locked_at: null,
    })
    .eq('id', publicationId)
    .eq('status', 'publishing');
  if (error) throw error;
}
