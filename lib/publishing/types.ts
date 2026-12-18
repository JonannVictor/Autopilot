// Publishing Engine types, in layers like the Creative Engine:
//  - persisted rows: social_accounts, social_account_tokens, publications
//    (types/database.ts, migration 0019);
//  - domain: SocialAccount, Publication (camelCase);
//  - views: what /settings and the /content card show (never a token);
//  - PublishingAdapter: what a platform integration implements. The rest of
//    the app never knows the details of a platform's API.
// No server imports: the UI uses these types too.

import type { ContentType } from '@/types/domain';

export const PLATFORMS = ['instagram'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const SOCIAL_ACCOUNT_STATUSES = ['connected', 'needs_reauth', 'disconnected'] as const;
export type SocialAccountStatus = (typeof SOCIAL_ACCOUNT_STATUSES)[number];

/**
 * scheduled: waiting for its time · pending: a transient failure waiting for an
 * automatic retry · publishing: an attempt holds it · published / cancelled:
 * final · failed: final for the automation (a user can try again).
 */
export const PUBLICATION_STATUSES = ['scheduled', 'pending', 'publishing', 'published', 'failed', 'cancelled'] as const;
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

/** Where an attempt came from: "Publicar agora", the scheduled time, an automatic retry, or a takeover of a stale attempt. */
export type AttemptTrigger = 'manual' | 'scheduled' | 'retry' | 'recovery';

/** What is published: a single image in the feed or as a story. */
export const PUBLICATION_FORMATS = ['feed_image', 'story_image'] as const;
export type PublicationFormat = (typeof PUBLICATION_FORMATS)[number];

export type SocialAccount = {
  id: string;
  organizationId: string;
  platform: Platform;
  externalAccountId: string;
  accountName: string;
  accountType: string | null;
  status: SocialAccountStatus;
  permissions: string[];
  connectedAt: string;
  connectedBy: string | null;
  expiresAt: string | null;
  lastVerifiedAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  /** Last automatic renewal of the token, last renewal attempt and failures in a row (scheduler). */
  tokenRefreshedAt: string | null;
  tokenRefreshAttemptedAt: string | null;
  tokenRefreshFailures: number;
  updatedAt: string;
};

export type Publication = {
  id: string;
  organizationId: string;
  contentId: string;
  creativeId: string;
  socialAccountId: string;
  platform: Platform;
  format: PublicationFormat;
  status: PublicationStatus;
  /** When a scheduled publication goes out (null: published on demand). */
  scheduledFor: string | null;
  /** When a transient failure is tried again (status pending). */
  nextRetryAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  containerId: string | null;
  mediaId: string | null;
  /**
   * Media ids of the frames already published, in order (story sequence).
   * Progress is saved after each frame so a retry never republishes a
   * screen that already went out. Empty for single-image publications
   * until they complete.
   */
  frameMediaIds: string[];
  permalink: string | null;
  accountName: string | null;
  externalAccountId: string | null;
  attempts: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lockedAt: string | null;
  /** Owner of the running attempt: only it records progress (backend only, never shown). */
  lockToken: string | null;
  requestedBy: string | null;
  createdAt: string;
  updatedAt: string;
};

/** How /settings shows a platform's connection. */
export type ConnectionState = 'not_connected' | 'connected' | 'action_required';

/**
 * The token of a connected account: valid; inside the renewal window (renewed
 * automatically before it expires); or a new connection is needed.
 */
export type TokenState = 'valid' | 'renewal_due' | 'reauth_required';

/** A connected account may (enabled) or may not yet (disabled: reconnect) have its insights read. */
export type InsightsState = 'enabled' | 'disabled';

export type SocialAccountView = {
  platform: Platform;
  state: ConnectionState;
  accountName: string | null;
  connectedAt: string | null;
  lastVerifiedAt: string | null;
  expiresAt: string | null;
  /** null when not connected. */
  tokenState: TokenState | null;
  /** Whole days until the token expires (null: unknown or not connected). */
  tokenDaysLeft: number | null;
  /** Last automatic renewal. */
  tokenRefreshedAt: string | null;
  /** Why an action is required (our own message, never a provider payload). */
  message: string | null;
  /** Insights permission of a connected account (null: not connected or action required). */
  insights: InsightsState | null;
  /** What the insights state means for the user (our own text). */
  insightsMessage: string | null;
};

/** Progress of a publication, derived from what is saved (waiting: scheduled or waiting for a retry). */
export type PublicationStage = 'waiting' | 'uploading' | 'publishing' | 'done' | 'failed';

/** What the /content card shows of a publication (polled while it runs). */
export type PublicationView = {
  id: string;
  status: PublicationStatus;
  stage: PublicationStage;
  format: PublicationFormat;
  accountName: string | null;
  scheduledFor: string | null;
  nextRetryAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  permalink: string | null;
  attempts: number;
  /** Attempts the automation makes (scheduled publications only). */
  maxAttempts: number | null;
  errorCode: string | null;
  message: string | null;
};

// -----------------------------------------------------------------------------
// Adapter contract
// -----------------------------------------------------------------------------

/**
 * A secret value (an access token) that never prints itself: logs, JSON and
 * error messages show "[redacted]". Only `reveal()` gives the value, and only
 * adapters and the encryption call it.
 */
export class SecretToken {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return '[redacted]';
  }

  toJSON(): string {
    return '[redacted]';
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return 'SecretToken([redacted])';
  }
}

/** A usable token and what the platform said about it. */
export type TokenGrant = {
  token: SecretToken;
  /** null: the platform did not say. */
  expiresAt: Date | null;
  issuedAt: Date;
};

/** The account a token belongs to, as the platform returns it. */
export type AccountProfile = {
  externalAccountId: string;
  accountName: string;
  accountType: string | null;
};

/** Result of the OAuth code exchange: a long-lived token, its account and the permissions granted. */
export type ConnectedAccount = TokenGrant & { profile: AccountProfile; permissions: string[] };

export type PublishInput = {
  token: SecretToken;
  externalAccountId: string;
  /** Public, short-lived URL of the JPEG (the platform downloads it). */
  imageUrl: string;
  /** Exactly the approved caption (feed only; stories have none). */
  caption: string | null;
  format: PublicationFormat;
  /** Container saved by a previous attempt: checked before anything is created. */
  existingContainerId: string | null;
  /** When the current attempt started (to recover a media published by a lost attempt). */
  startedAt: Date;
};

export type PublishHooks = {
  /** Called as soon as a container exists: it must be saved BEFORE the final publish call. */
  onContainer(containerId: string): Promise<void>;
  /** Last check before the final publish call (e.g. the content was reopened meanwhile): throw to stop. */
  beforePublish(): Promise<void>;
  /** Progress (for logs). */
  onStage?(stage: 'container_created' | 'container_ready' | 'published'): void;
};

export type PublishResult = {
  containerId: string;
  mediaId: string | null;
  permalink: string | null;
  /** The container was already published by an earlier attempt: nothing was published now. */
  recovered: boolean;
};

export interface PublishingAdapter {
  readonly platform: Platform;
  /** Which content formats this platform publishes now (null: not supported yet). */
  supports(format: ContentType | string): PublicationFormat | null;
  /** Where to send the user to grant access (official OAuth URL). */
  authorizeUrl(input: { state: string; redirectUri: string }): string;
  /** Exchanges the authorization code for a long-lived token and reads the account. */
  exchangeCode(input: { code: string; redirectUri: string }): Promise<ConnectedAccount>;
  /** Checks that the token still works and returns its account. */
  verify(token: SecretToken): Promise<AccountProfile>;
  /** A new token with a new expiry (when the platform allows it). */
  refresh(token: SecretToken): Promise<TokenGrant>;
  /** Publishes one image (create container → wait → publish), resuming a saved container. */
  publish(input: PublishInput, hooks: PublishHooks): Promise<PublishResult>;
}
