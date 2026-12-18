// The app's Publishing Engine wiring: configuration from the environment, the
// real Instagram adapter and the service-role store. Server only: the app
// secret, the encryption key and the service-role key never leave the server.
//
// Environment (names only, see .env.example):
//   META_INSTAGRAM_APP_ID, META_INSTAGRAM_APP_SECRET — "API setup with
//   Instagram login" of the Meta app; SOCIAL_TOKEN_ENCRYPTION_KEY — 32 random
//   bytes in base64. Missing any of them: the integration is "not configured".

import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getContentItem } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { getCreative } from '@/lib/creative/repository';
import { CREATIVES_BUCKET } from '@/lib/creative/storage';
import type { Database } from '@/types/database';
import { InstagramAdapter } from './adapters/instagram';
import { deriveKeys, encryptToken, type PublishingKeys } from './crypto';
import {
  completePublication,
  failPublication,
  getSocialAccount,
  loadToken,
  recordPublicationAttempt,
  retryPublicationLater,
  saveConnectedAccount,
  savePublicationContainer,
  savePublicationFrameProgress,
  saveToken,
  updateAccount,
} from './repository';
import type { PublishingDeps } from './service';
import { SecretToken, type PublishingAdapter } from './types';

type Client = SupabaseClient<Database>;

/**
 * Lifetime of the public URL of an image sent to the platform: long enough for
 * the platform to download it while the container is created and published,
 * short enough not to stay usable. Only that one file, never the bucket.
 */
export const SIGNED_IMAGE_TTL_SECONDS = 15 * 60;

/** Path of the OAuth callback; the full URL must be registered in the Meta app. */
export const INSTAGRAM_CALLBACK_PATH = '/api/social/instagram/callback';

/** httpOnly cookie carrying the signed OAuth state, sent only to the callback. */
export const INSTAGRAM_OAUTH_COOKIE = 'autopilot_ig_oauth';

export function instagramRedirectUri(siteUrl: string): string {
  return `${siteUrl.replace(/\/+$/, '')}${INSTAGRAM_CALLBACK_PATH}`;
}

export function getPublishingKeys(): PublishingKeys | null {
  return deriveKeys(process.env.SOCIAL_TOKEN_ENCRYPTION_KEY);
}

/** The Instagram adapter, or null when the Meta app is not configured. */
export function getInstagramAdapter(): InstagramAdapter | null {
  const appId = process.env.META_INSTAGRAM_APP_ID?.trim();
  const appSecret = process.env.META_INSTAGRAM_APP_SECRET?.trim();
  if (!appId || !/^[0-9]{5,32}$/.test(appId) || !appSecret) return null;
  return new InstagramAdapter({ appId, appSecret: new SecretToken(appSecret) });
}

export function isInstagramConfigured(): boolean {
  return getInstagramAdapter() !== null && getPublishingKeys() !== null;
}

function log(event: 'publication' | 'account', entry: Record<string, unknown>) {
  // One JSON line per event (Vercel logs); tokens and URLs are never part of an entry.
  console.info(`[publishing] ${event}`, JSON.stringify(entry));
}

/** Real dependencies for the service, or null when something is not configured. */
export function getPublishingDeps(admin: Client): PublishingDeps | null {
  const adapter = getInstagramAdapter();
  const keys = getPublishingKeys();
  if (!adapter || !keys) return null;
  return createPublishingDeps(admin, adapter, keys);
}

/** The service-role store with a given adapter and keys (the app's, or a test's fake platform). */
export function createPublishingDeps(admin: Client, adapter: PublishingAdapter, keys: PublishingKeys): PublishingDeps {
  return {
    adapter,
    keys,
    store: {
      loadToken: (owner) => loadToken(admin, owner),
      saveToken: (owner, grant) => saveToken(admin, owner, encryptToken(grant.token, owner, keys), grant),
      saveAccount: (input) => saveConnectedAccount(admin, input),
      updateAccount: (owner, update) => updateAccount(admin, owner, update),
      saveContainer: (publication, containerId) => savePublicationContainer(admin, publication, containerId),
      saveFrameProgress: (publication, progress) => savePublicationFrameProgress(admin, publication, progress),
      complete: (publication, done) => completePublication(admin, publication, done),
      fail: (publication, failure) => failPublication(admin, publication, failure),
      retryLater: (publication, failure) => retryPublicationLater(admin, publication, failure),
      recordAttempt: (record) => recordPublicationAttempt(admin, record),
      stillPublishable: async (publication) => {
        const [item, creative, account] = await Promise.all([
          getContentItem(admin, publication.organizationId, publication.contentId),
          getCreative(admin, publication.organizationId, publication.creativeId),
          getSocialAccount(admin, publication.organizationId, publication.platform),
        ]);
        return Boolean(
          item &&
            ['approved', 'scheduled'].includes(item.status) &&
            creative &&
            creative.contentId === item.id &&
            creative.isCurrent &&
            creative.status === 'approved' &&
            creative.sourceFingerprint === creativeFingerprint(item) &&
            account &&
            account.id === publication.socialAccountId &&
            account.status === 'connected',
        );
      },
    },
    signImageUrl: async (storagePath) => {
      const { data, error } = await admin.storage.from(CREATIVES_BUCKET).createSignedUrl(storagePath, SIGNED_IMAGE_TTL_SECONDS);
      if (error || !data?.signedUrl) throw error ?? new Error('No signed URL');
      return data.signedUrl;
    },
    log,
    now: () => new Date(),
  };
}
