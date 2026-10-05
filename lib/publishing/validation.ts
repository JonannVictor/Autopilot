// Pure rules of the Publishing Engine (no network, no database): which formats
// are published, the platform's limits on the image and the caption, the
// "Publicar agora" checklist, the request bodies, the OAuth callback query and
// the views of /settings and of the /content card. The routes, the service and
// the UI use the same functions; the database (migration 0019) checks again.

import { z } from 'zod';
import type { PublishingReadiness } from '@/lib/creative/readiness';
import { MAX_ATTEMPTS } from '@/lib/scheduler/retry';
import { SCHEDULER_POLICY } from '@/lib/scheduler/types';
import type { ContentStatus } from '@/types/domain';
import { grantsInsights } from './adapters/instagram-insights';
import { publishingErrorMessage, type PublishingErrorCode } from './errors';
import type {
  InsightsState,
  Publication,
  PublicationFormat,
  PublicationStage,
  PublicationView,
  SocialAccount,
  SocialAccountView,
  TokenState,
} from './types';

// -----------------------------------------------------------------------------
// Formats and platform limits (Instagram content publishing, checked 2026-10-02)
// -----------------------------------------------------------------------------

/**
 * What each content format becomes. Feed post and story: one JPEG. Reels are
 * videos (the Creative Engine only makes their cover) and carousels have no
 * creative yet: not published in this stage.
 */
export function publicationFormatFor(contentType: string): PublicationFormat | null {
  if (contentType === 'post') return 'feed_image';
  if (contentType === 'story') return 'story_image';
  return null;
}

export const PUBLICATION_FORMAT_LABELS: Record<PublicationFormat, string> = {
  feed_image: 'Post no feed',
  story_image: 'Story',
};

/** "JPEG is the only image format supported"; max 8 MB. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Feed images: aspect ratio from 4:5 to 1.91:1. */
export const FEED_ASPECT = { min: 4 / 5, max: 1.91 } as const;
/** Width range the platform accepts without rejecting (it scales within it). */
export const IMAGE_WIDTH = { min: 320, max: 1440 } as const;
/** Caption: 2,200 characters, up to 30 hashtags and 20 @ mentions. */
export const CAPTION_LIMITS = { characters: 2200, hashtags: 30, mentions: 20 } as const;

const HASHTAG = /(^|[^\p{L}\p{N}_&])#[\p{L}\p{N}_]+/gu;
const MENTION = /(^|[^\p{L}\p{N}_.])@[A-Za-z0-9._]+/gu;

/** Counts what the platform limits in a caption. */
export function captionStats(caption: string): { characters: number; hashtags: number; mentions: number } {
  return {
    characters: [...caption].length,
    hashtags: [...caption.matchAll(HASHTAG)].length,
    mentions: [...caption.matchAll(MENTION)].length,
  };
}

/** The caption that will be published (exactly the approved one), or the reason it cannot be. */
export function captionFor(format: PublicationFormat, caption: string | null): { caption: string | null } | { error: PublishingErrorCode } {
  // Stories have no caption.
  if (format === 'story_image') return { caption: null };
  const text = caption ?? '';
  const stats = captionStats(text);
  if (stats.characters > CAPTION_LIMITS.characters || stats.hashtags > CAPTION_LIMITS.hashtags || stats.mentions > CAPTION_LIMITS.mentions) {
    return { error: 'invalid_caption' };
  }
  return { caption: text.length > 0 ? text : null };
}

export type CreativeFile = { mimeType: string | null; byteSize: number | null; width: number | null; height: number | null; storagePath: string | null };

/** Whether the creative file is something the platform accepts for this format. */
export function creativeFileProblem(file: CreativeFile, format: PublicationFormat): PublishingErrorCode | null {
  if (!file.storagePath || file.mimeType !== 'image/jpeg') return 'invalid_creative';
  if (!file.byteSize || file.byteSize > MAX_IMAGE_BYTES) return 'invalid_creative';
  if (!file.width || !file.height || file.width < IMAGE_WIDTH.min || file.width > IMAGE_WIDTH.max) return 'invalid_creative';
  if (format === 'feed_image') {
    const ratio = file.width / file.height;
    // Small tolerance for rounding (1024×1280 is exactly 0.8).
    if (ratio < FEED_ASPECT.min - 0.001 || ratio > FEED_ASPECT.max + 0.001) return 'invalid_creative';
  }
  return null;
}

// -----------------------------------------------------------------------------
// Views
// -----------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The token of a connected account: needs a new connection (flagged, or
 * expired), inside the renewal window (the scheduler renews it before it
 * expires), or valid.
 */
export function tokenStateOf(account: Pick<SocialAccount, 'status' | 'expiresAt'>, now = Date.now()): TokenState {
  if (account.status !== 'connected') return 'reauth_required';
  if (!account.expiresAt) return 'valid';
  const left = new Date(account.expiresAt).getTime() - now;
  if (left <= 0) return 'reauth_required';
  return left <= SCHEDULER_POLICY.renewalWindowMs ? 'renewal_due' : 'valid';
}

// -----------------------------------------------------------------------------
// Insights access (Etapa 4.1): one rule for /settings and the future analytics
// -----------------------------------------------------------------------------

export const INSIGHTS_DISABLED_MESSAGE = 'Reconecte o Instagram para permitir que o Autopilot analise o desempenho das publicações.';
export const INSIGHTS_ENABLED_MESSAGE = 'O Autopilot pode ler o desempenho das publicações desta conta.';

/**
 * Connected (working token, not expired) + the insights permission granted →
 * "enabled"; connected without it → "disabled" (a new connection grants it).
 * null: not connected, or the connection itself needs action first. The
 * permissions are what the OAuth answered (social_accounts.permissions).
 */
export function insightsStateOf(account: Pick<SocialAccount, 'status' | 'expiresAt' | 'permissions'> | null, now = Date.now()): InsightsState | null {
  if (!account || account.status !== 'connected') return null;
  if (account.expiresAt !== null && new Date(account.expiresAt).getTime() <= now) return null;
  return grantsInsights(account.permissions) ? 'enabled' : 'disabled';
}

/** Whether insights of this account may be read now. */
export function canReadInsights(account: Pick<SocialAccount, 'status' | 'expiresAt' | 'permissions'> | null, now = Date.now()): boolean {
  return insightsStateOf(account, now) === 'enabled';
}

/** How /settings shows an account (null: never connected). */
export function socialAccountView(account: SocialAccount | null, now = Date.now()): SocialAccountView {
  if (!account || account.status === 'disconnected') {
    return {
      platform: 'instagram',
      state: 'not_connected',
      accountName: null,
      connectedAt: null,
      lastVerifiedAt: null,
      expiresAt: null,
      tokenState: null,
      tokenDaysLeft: null,
      tokenRefreshedAt: null,
      message: null,
      insights: null,
      insightsMessage: null,
    };
  }
  const expired = account.expiresAt !== null && new Date(account.expiresAt).getTime() <= now;
  const actionRequired = account.status === 'needs_reauth' || expired;
  const insights = insightsStateOf(account, now);
  return {
    platform: account.platform,
    state: actionRequired ? 'action_required' : 'connected',
    accountName: account.accountName,
    connectedAt: account.connectedAt,
    lastVerifiedAt: account.lastVerifiedAt,
    expiresAt: account.expiresAt,
    tokenState: tokenStateOf(account, now),
    tokenDaysLeft: account.expiresAt ? Math.max(0, Math.floor((new Date(account.expiresAt).getTime() - now) / DAY_MS)) : null,
    tokenRefreshedAt: account.tokenRefreshedAt,
    message: actionRequired ? (expired ? publishingErrorMessage('token_expired') : (account.lastErrorMessage ?? publishingErrorMessage(account.lastErrorCode))) : null,
    insights,
    insightsMessage: insights === 'enabled' ? INSIGHTS_ENABLED_MESSAGE : insights === 'disabled' ? INSIGHTS_DISABLED_MESSAGE : null,
  };
}

/** A publication left "publishing" longer than this is shown as interrupted (the next attempt takes it over). */
export const PUBLISHING_STALE_MS = 10 * 60 * 1000;

export function isStalePublication(publication: Pick<Publication, 'status' | 'lockedAt'>, now = Date.now()): boolean {
  return publication.status === 'publishing' && publication.lockedAt !== null && now - new Date(publication.lockedAt).getTime() > PUBLISHING_STALE_MS;
}

function stageOf(publication: Publication, stale: boolean): PublicationStage {
  if (publication.status === 'published') return 'done';
  if (publication.status === 'failed' || publication.status === 'cancelled' || stale) return 'failed';
  if (publication.status === 'scheduled' || publication.status === 'pending') return 'waiting';
  return publication.containerId ? 'publishing' : 'uploading';
}

export function publicationView(publication: Publication, now = Date.now()): PublicationView {
  const stale = isStalePublication(publication, now);
  const failed = publication.status === 'failed' || stale;
  // A waiting retry keeps the (transient) reason of the last failure.
  const showsError = failed || publication.status === 'pending';
  const errorCode = stale ? 'timeout' : publication.lastErrorCode;
  return {
    id: publication.id,
    status: stale ? 'failed' : publication.status,
    stage: stageOf(publication, stale),
    format: publication.format,
    accountName: publication.accountName,
    scheduledFor: publication.scheduledFor,
    nextRetryAt: publication.status === 'pending' ? publication.nextRetryAt : null,
    startedAt: publication.startedAt,
    completedAt: publication.completedAt,
    permalink: publication.permalink,
    attempts: publication.attempts,
    maxAttempts: publication.scheduledFor ? MAX_ATTEMPTS : null,
    errorCode: showsError ? errorCode : null,
    message: showsError && errorCode ? (publication.lastErrorMessage ?? publishingErrorMessage(errorCode)) : null,
  };
}

// -----------------------------------------------------------------------------
// "Publicar agora" checklist
// -----------------------------------------------------------------------------

export type PublishCheckKey = 'content_approved' | 'creative_approved' | 'account_connected' | 'format_supported';

export type PublishCheck = { key: PublishCheckKey; ok: boolean; label: string };

export type PublishChecklist = {
  ready: boolean;
  checks: PublishCheck[];
  /** Why the button is disabled (first missing item, or the role), null when it may be clicked. */
  blockedReason: string | null;
};

export function publishChecklist({
  contentStatus,
  contentType,
  readiness,
  account,
  canPublish,
}: {
  contentStatus: ContentStatus;
  contentType: string;
  /** The Creative Engine's "ready to publish" (content approved + current creative approved and up to date). */
  readiness: PublishingReadiness;
  account: SocialAccountView;
  canPublish: boolean;
}): PublishChecklist {
  const contentApproved = ['approved', 'scheduled'].includes(contentStatus);
  const creativeCheck = readiness.checks.find((check) => check.key === 'creative_approved');
  const upToDate = readiness.checks.find((check) => check.key === 'creative_up_to_date');
  const creativeApproved = Boolean(creativeCheck?.ok) && upToDate?.ok !== false;
  const connected = account.state === 'connected';
  const format = publicationFormatFor(contentType);

  const checks: PublishCheck[] = [
    { key: 'content_approved', ok: contentApproved, label: contentApproved ? 'Conteúdo aprovado' : 'Aprovar o conteúdo' },
    {
      key: 'creative_approved',
      ok: creativeApproved,
      label: creativeApproved
        ? 'Criativo atual aprovado'
        : upToDate && !upToDate.ok
          ? 'Recompor o criativo com o texto atual e aprová-lo'
          : (creativeCheck?.label ?? 'Gerar e aprovar um criativo'),
    },
    {
      key: 'account_connected',
      ok: connected,
      label: connected
        ? `Conta Instagram conectada${account.accountName ? ` (@${account.accountName})` : ''}`
        : account.state === 'action_required'
          ? 'Reconectar o Instagram em Configurações'
          : 'Conectar o Instagram em Configurações',
    },
    {
      key: 'format_supported',
      ok: format !== null,
      label: format ? `Formato suportado (${PUBLICATION_FORMAT_LABELS[format]})` : 'Formato ainda não publicável (só post e story com imagem única)',
    },
  ];

  // An unsupported format is the reason even when other items are missing (fixing them would not help).
  const missing = checks.find((check) => check.key === 'format_supported' && !check.ok) ?? checks.find((check) => !check.ok);
  const ready = !missing;
  const blockedReason = missing
    ? `Falta: ${missing.label.charAt(0).toLowerCase()}${missing.label.slice(1)}.`
    : canPublish
      ? null
      : 'Somente proprietários e administradores podem publicar.';
  return { ready, checks, blockedReason };
}

// -----------------------------------------------------------------------------
// Requests
// -----------------------------------------------------------------------------

export const publishRequestSchema = z.object({ contentId: z.uuid() });

/**
 * The OAuth callback query. The platform appends "#_" to the redirect, which
 * is not part of the code (browsers drop fragments; stripped anyway).
 */
export function parseOAuthCallback(params: URLSearchParams): { code: string | null; state: string | null; error: string | null } {
  const raw = params.get('code');
  const code = raw ? raw.replace(/#_$/, '').trim() : null;
  return {
    code: code && /^[A-Za-z0-9._~+/=-]{10,2048}$/.test(code) ? code : null,
    state: params.get('state'),
    error: params.get('error'),
  };
}
