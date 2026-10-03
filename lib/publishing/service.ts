// Publishing Engine orchestration, platform-agnostic (the adapter knows the
// platform) and framework-agnostic (dependencies are injected, so the tests
// run it with a fake adapter and an in-memory store):
//  - checkPublishable(): every reason a content cannot be published now, in
//    the order the user would fix them (also checked by the database);
//  - runPublication(): one reserved attempt — token → short-lived public URL of
//    the image → adapter (container saved BEFORE the final call; last check of
//    the content before it) → result recorded, logged and kept in the history
//    (publication_attempts). "Publicar agora" and the scheduler (lib/scheduler)
//    both call it: the scheduler only adds when to try again after a transient
//    failure;
//  - connectAccount() / verifyAccount(): the OAuth result and the "Verificar"
//    button (refreshes a token at least 24 h old: an explicit user action, no
//    background renewal).
// Tokens only exist decrypted in memory, inside these functions.

import type { ContentStatus } from '@/types/domain';
import { decryptToken, type PublishingKeys, type TokenOwner } from './crypto';
import {
  errorSummary,
  publishingErrorCode,
  publishingErrorMessage,
  PublishingError,
  REAUTH_CODES,
  type PublishingErrorCode,
} from './errors';
import type { AccountUpdate, AttemptRecord, HeldPublication, StoredToken } from './repository';
import type { AccountProfile, AttemptTrigger, Platform, Publication, PublicationFormat, PublishingAdapter, SocialAccount, TokenGrant } from './types';
import { captionFor, creativeFileProblem, isStalePublication, publicationFormatFor } from './validation';

// -----------------------------------------------------------------------------
// Before publishing
// -----------------------------------------------------------------------------

export type PublishableContent = { id: string; status: ContentStatus; format: string; caption: string | null; fingerprint: string };

export type PublishableCreative = {
  id: string;
  contentId: string;
  status: string;
  isCurrent: boolean;
  preset: string;
  sourceFingerprint: string | null;
  mimeType: string | null;
  byteSize: number | null;
  width: number | null;
  height: number | null;
  storagePath: string | null;
};

export type PublishPlan = { format: PublicationFormat; caption: string | null; creative: PublishableCreative; account: SocialAccount };

const PRESET_OF: Record<PublicationFormat, string> = { feed_image: 'feed_portrait', story_image: 'story' };

/**
 * Whether this content can be published now on this account, and how. Throws
 * a PublishingError with the first reason it cannot. `existing` is the live
 * publication of the content on the platform, if any.
 */
export function checkPublishable({
  content,
  creative,
  account,
  existing,
  now = Date.now(),
}: {
  content: PublishableContent;
  /** The CURRENT creative of the content (null: none). */
  creative: PublishableCreative | null;
  account: SocialAccount | null;
  existing: Publication | null;
  now?: number;
}): PublishPlan {
  if (existing?.status === 'published') throw new PublishingError('already_published');
  // Only a running attempt blocks; a scheduled or waiting one can be published now (it takes the row over).
  if (existing?.status === 'publishing' && !isStalePublication(existing, now)) throw new PublishingError('in_progress');

  if (!['approved', 'scheduled'].includes(content.status)) throw new PublishingError('content_not_approved');
  const format = publicationFormatFor(content.format);
  if (!format) throw new PublishingError('unsupported_format');

  if (!creative || !creative.isCurrent || creative.contentId !== content.id || creative.status !== 'approved') throw new PublishingError('creative_not_approved');
  if (creative.sourceFingerprint !== content.fingerprint) throw new PublishingError('creative_outdated');
  if (creative.preset !== PRESET_OF[format] || creativeFileProblem(creative, format)) throw new PublishingError('invalid_creative');

  const caption = captionFor(format, content.caption);
  if ('error' in caption) throw new PublishingError(caption.error);

  if (!account || account.status === 'disconnected') throw new PublishingError('account_disconnected');
  if (account.status === 'needs_reauth') throw new PublishingError(REAUTH_CODES.includes(account.lastErrorCode as PublishingErrorCode) ? (account.lastErrorCode as PublishingErrorCode) : 'token_expired');
  if (account.expiresAt && new Date(account.expiresAt).getTime() <= now) throw new PublishingError('token_expired');

  return { format, caption: caption.caption, creative, account };
}

// -----------------------------------------------------------------------------
// Dependencies
// -----------------------------------------------------------------------------

export type PublishingLogEntry = Record<string, string | number | boolean | null | undefined>;

export type PublishingDeps = {
  adapter: PublishingAdapter;
  keys: PublishingKeys;
  store: {
    loadToken(owner: TokenOwner): Promise<StoredToken | null>;
    saveToken(owner: TokenOwner, grant: TokenGrant): Promise<void>;
    saveAccount(input: { organizationId: string; platform: Platform; profile: AccountProfile; permissions: string[]; expiresAt: Date | null; connectedBy: string }): Promise<SocialAccount>;
    updateAccount(owner: TokenOwner, update: AccountUpdate): Promise<SocialAccount>;
    /** Progress is written only by the attempt holding the publication's lock token. */
    saveContainer(publication: HeldPublication, containerId: string): Promise<void>;
    complete(publication: HeldPublication, done: { containerId: string; mediaId: string | null; permalink: string | null; accountName: string; externalAccountId: string }): Promise<Publication>;
    fail(publication: HeldPublication, failure: { code: string; message: string }): Promise<void>;
    /** A transient failure that will be tried again (status pending). */
    retryLater(publication: HeldPublication, failure: { code: string; message: string; nextRetryAt: Date }): Promise<void>;
    /** History of the attempt (best effort: a failure to record never changes the outcome). */
    recordAttempt(record: AttemptRecord): Promise<void>;
    /** Re-reads, right before the final publish call, whether the content may still be published. */
    stillPublishable(publication: Publication): Promise<boolean>;
  };
  /** A short-lived public URL of a creative file (the platform downloads it). Never logged. */
  signImageUrl(storagePath: string): Promise<string>;
  log(event: 'publication' | 'account', entry: PublishingLogEntry): void;
  now(): Date;
};

function ownerOf(account: Pick<SocialAccount, 'id' | 'organizationId'>): TokenOwner {
  return { socialAccountId: account.id, organizationId: account.organizationId };
}

async function readToken(account: SocialAccount, deps: PublishingDeps) {
  const stored = await deps.store.loadToken(ownerOf(account));
  if (!stored) throw new PublishingError('account_disconnected');
  try {
    return { stored, token: decryptToken(stored, ownerOf(account), deps.keys) };
  } catch {
    // Another key, or a tampered row: the only way forward is a new connection.
    throw new PublishingError('token_expired');
  }
}

/** Marks the account as needing a new connection when the failure says so. */
async function flagAccount(account: SocialAccount, code: PublishingErrorCode, deps: PublishingDeps): Promise<void> {
  if (!REAUTH_CODES.includes(code)) return;
  await deps.store
    .updateAccount(ownerOf(account), { status: 'needs_reauth', lastError: { code, message: publishingErrorMessage(code) } })
    .catch((error: unknown) => console.error('[publishing] could not flag the account', error));
}

function errorDetail(error: unknown): PublishingLogEntry {
  if (!(error instanceof PublishingError) || !error.detail) return {};
  return { platformStatus: error.detail.status, platformCode: error.detail.code, platformSubcode: error.detail.subcode, platformTrace: error.detail.traceId };
}

// -----------------------------------------------------------------------------
// Publishing
// -----------------------------------------------------------------------------

export type RunPublicationInput = {
  publication: Publication;
  plan: PublishPlan;
  /** Where the image came from (observability). */
  creativeOrigin: { provider: string | null; model: string | null };
  /** Who started this attempt (history). Default: "Publicar agora". */
  trigger?: AttemptTrigger;
  /**
   * When to try again after a failure, or null to fail now. Only the
   * scheduler passes it (retry of scheduled publications); without it a
   * failure is final, as in "Publicar agora".
   */
  retry?: (failure: { attempts: number; code: PublishingErrorCode; retryable: boolean }) => Date | null;
};

export type RunPublicationResult = {
  status: 'published' | 'failed' | 'retry_scheduled' | 'uncertain';
  code?: PublishingErrorCode;
  publication?: Publication;
  nextRetryAt?: Date;
};

/** One reserved attempt. Never throws: the outcome is recorded on the publication, logged and kept in the history. */
export async function runPublication({ publication, plan, creativeOrigin, trigger = 'manual', retry }: RunPublicationInput, deps: PublishingDeps): Promise<RunPublicationResult> {
  const startedAt = deps.now();
  const started = startedAt.getTime();
  const base: PublishingLogEntry = {
    publicationId: publication.id,
    organizationId: publication.organizationId,
    accountId: publication.socialAccountId,
    contentId: publication.contentId,
    platform: publication.platform,
    format: plan.format,
    attempts: publication.attempts,
    trigger,
    resumedContainer: Boolean(publication.containerId),
    creativeProvider: creativeOrigin.provider,
    creativeModel: creativeOrigin.model,
  };
  const { account } = plan;
  let containerId = publication.containerId;

  const history = async (result: AttemptRecord['result'], extra: { errorCode?: string | null; error?: unknown; nextRetryAt?: Date | null } = {}) => {
    const detail = extra.error instanceof PublishingError ? extra.error.detail : undefined;
    await deps.store
      .recordAttempt({
        publicationId: publication.id,
        organizationId: publication.organizationId,
        socialAccountId: publication.socialAccountId,
        attempt: Math.max(1, publication.attempts),
        trigger,
        startedAt,
        finishedAt: deps.now(),
        result,
        errorCode: extra.errorCode ?? null,
        platform: detail ? { status: detail.status, code: detail.code, subcode: detail.subcode, traceId: detail.traceId } : undefined,
        nextRetryAt: extra.nextRetryAt ?? null,
      })
      .catch((error: unknown) => console.error('[publishing] could not record the attempt', errorSummary(error)));
  };

  try {
    const { token } = await readToken(account, deps);
    if (!plan.creative.storagePath) throw new PublishingError('invalid_creative');
    const imageUrl = await deps.signImageUrl(plan.creative.storagePath);

    const result = await deps.adapter.publish(
      {
        token,
        externalAccountId: account.externalAccountId,
        imageUrl,
        caption: plan.caption,
        format: plan.format,
        existingContainerId: publication.containerId,
        startedAt: new Date(publication.startedAt ?? started),
      },
      {
        onContainer: async (id) => {
          containerId = id;
          await deps.store.saveContainer(publication, id);
        },
        beforePublish: async () => {
          if (!(await deps.store.stillPublishable(publication))) throw new PublishingError('content_changed');
        },
      },
    );

    const done = {
      containerId: result.containerId,
      mediaId: result.mediaId,
      permalink: result.permalink,
      accountName: account.accountName,
      externalAccountId: account.externalAccountId,
    };
    // It went out: recording it must never turn into "failed". One retry; then
    // the row stays "publishing" and the next attempt recovers it from the
    // saved container (PUBLISHED → nothing is published again).
    let saved: Publication;
    try {
      saved = await deps.store.complete(publication, done).catch(() => deps.store.complete(publication, done));
    } catch (saveError) {
      console.error('[publishing] published but could not record it', saveError);
      deps.log('publication', { ...base, status: 'uncertain', errorCode: 'unexpected', containerId: result.containerId, mediaId: result.mediaId });
      await history('uncertain', { errorCode: 'unexpected' });
      return { status: 'uncertain', code: 'unexpected' };
    }
    deps.log('publication', {
      ...base,
      status: 'published',
      recovered: result.recovered,
      durationMs: deps.now().getTime() - started,
      containerId: result.containerId,
      mediaId: result.mediaId,
      permalink: result.permalink,
    });
    await history('published');
    return { status: 'published', publication: saved };
  } catch (error) {
    const code = publishingErrorCode(error);
    const entry = { ...base, durationMs: deps.now().getTime() - started, errorCode: code, containerId, ...errorDetail(error) };

    if (error instanceof PublishingError && error.uncertain) {
      // Maybe published: leave it "publishing" (the next attempt checks the container).
      deps.log('publication', { ...entry, status: 'uncertain' });
      await history('uncertain', { errorCode: code, error });
      return { status: 'uncertain', code };
    }
    if (!(error instanceof PublishingError)) console.error('[publishing] unexpected failure', error instanceof Error ? error.name : 'unknown');

    await flagAccount(account, code, deps);
    // An error of our own side (not a PublishingError) happened before the final
    // call could be confirmed or not at all: the container check makes it safe to try again.
    const retryable = error instanceof PublishingError ? error.retryable : true;
    const nextRetryAt = retry?.({ attempts: publication.attempts, code, retryable }) ?? null;
    if (nextRetryAt) {
      try {
        await deps.store.retryLater(publication, { code, message: publishingErrorMessage(code), nextRetryAt });
        deps.log('publication', { ...entry, status: 'retry_scheduled', nextRetryAt: nextRetryAt.toISOString() });
        await history('retry_scheduled', { errorCode: code, error, nextRetryAt });
        return { status: 'retry_scheduled', code, nextRetryAt };
      } catch (retryError) {
        console.error('[publishing] could not schedule the retry', retryError instanceof Error ? retryError.message : 'unknown');
      }
    }
    await deps.store
      .fail(publication, { code, message: publishingErrorMessage(code) })
      .catch((failError: unknown) => console.error('[publishing] could not record the failure', failError));
    deps.log('publication', { ...entry, status: 'failed' });
    await history('failed', { errorCode: code, error });
    return { status: 'failed', code };
  }
}

/**
 * A claimed attempt that cannot run (not ready any more): recorded as failed
 * with the reason, without calling the platform.
 */
export async function abandonPublication(
  publication: Publication,
  code: PublishingErrorCode,
  trigger: AttemptTrigger,
  deps: PublishingDeps,
): Promise<void> {
  const now = deps.now();
  await deps.store.fail(publication, { code, message: publishingErrorMessage(code) });
  deps.log('publication', {
    publicationId: publication.id,
    organizationId: publication.organizationId,
    accountId: publication.socialAccountId,
    contentId: publication.contentId,
    platform: publication.platform,
    attempts: publication.attempts,
    trigger,
    status: 'failed',
    errorCode: code,
    durationMs: 0,
  });
  await deps.store
    .recordAttempt({
      publicationId: publication.id,
      organizationId: publication.organizationId,
      socialAccountId: publication.socialAccountId,
      attempt: Math.max(1, publication.attempts),
      trigger,
      startedAt: now,
      finishedAt: now,
      result: 'failed',
      errorCode: code,
      nextRetryAt: null,
    })
    .catch((error: unknown) => console.error('[publishing] could not record the attempt', errorSummary(error)));
}

// -----------------------------------------------------------------------------
// Accounts
// -----------------------------------------------------------------------------

/** The OAuth callback after the state was verified: exchanges the code and stores the account and the encrypted token. */
export async function connectAccount(
  input: { code: string; redirectUri: string; organizationId: string; userId: string },
  deps: PublishingDeps,
): Promise<SocialAccount> {
  const connected = await deps.adapter.exchangeCode({ code: input.code, redirectUri: input.redirectUri });
  const account = await deps.store.saveAccount({
    organizationId: input.organizationId,
    platform: deps.adapter.platform,
    profile: connected.profile,
    permissions: connected.permissions,
    expiresAt: connected.expiresAt,
    connectedBy: input.userId,
  });
  try {
    await deps.store.saveToken(ownerOf(account), connected);
  } catch (error) {
    await deps.store.updateAccount(ownerOf(account), { status: 'needs_reauth', lastError: { code: 'oauth_failed', message: publishingErrorMessage('oauth_failed') } }).catch(() => undefined);
    throw error;
  }
  deps.log('account', {
    event: 'connected',
    organizationId: input.organizationId,
    platform: account.platform,
    externalAccountId: account.externalAccountId,
    accountType: account.accountType,
    expiresAt: account.expiresAt,
  });
  return account;
}

/** Instagram refreshes only tokens at least 24 hours old. */
export const REFRESH_MIN_AGE_MS = 24 * 60 * 60 * 1000;

export type VerifyResult = { ok: true; account: SocialAccount; refreshed: boolean } | { ok: false; code: PublishingErrorCode; account: SocialAccount | null };

/** "Verificar": the token still works for the same account (and, when allowed, gets a new expiry). */
export async function verifyAccount(account: SocialAccount, deps: PublishingDeps): Promise<VerifyResult> {
  const owner = ownerOf(account);
  try {
    const { stored, token } = await readToken(account, deps);
    const profile = await deps.adapter.verify(token);
    if (profile.externalAccountId !== account.externalAccountId) throw new PublishingError('token_expired');

    let expiresAt = stored.expiresAt ? new Date(stored.expiresAt) : null;
    let refreshed = false;
    if (deps.now().getTime() - new Date(stored.issuedAt).getTime() >= REFRESH_MIN_AGE_MS) {
      const grant = await deps.adapter.refresh(token);
      await deps.store.saveToken(owner, grant);
      expiresAt = grant.expiresAt;
      refreshed = true;
    }
    const updated = await deps.store.updateAccount(owner, {
      status: 'connected',
      lastVerifiedAt: deps.now(),
      expiresAt,
      lastError: null,
      profile,
      ...(refreshed ? { tokenRefreshedAt: deps.now(), tokenRefreshFailures: 0 } : {}),
    });
    deps.log('account', { event: 'verified', organizationId: account.organizationId, platform: account.platform, refreshed, expiresAt: updated.expiresAt });
    return { ok: true, account: updated, refreshed };
  } catch (error) {
    const code = publishingErrorCode(error);
    deps.log('account', { event: 'verify_failed', organizationId: account.organizationId, platform: account.platform, errorCode: code, ...errorDetail(error) });
    if (REAUTH_CODES.includes(code) || code === 'account_disconnected') {
      const updated = await deps.store
        .updateAccount(owner, { status: 'needs_reauth', lastVerifiedAt: deps.now(), lastError: { code, message: publishingErrorMessage(code) } })
        .catch(() => null);
      return { ok: false, code, account: updated };
    }
    return { ok: false, code, account };
  }
}

