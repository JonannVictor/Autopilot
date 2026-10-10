// Instagram adapter: Instagram API with Instagram Login (Business Login for
// Instagram), the only place that knows Meta's endpoints. Checked against the
// official documentation on 2026-10-02:
//  - authorize:  https://www.instagram.com/oauth/authorize (client_id,
//    redirect_uri, response_type=code, scope, state);
//  - code → short-lived token (1 h): POST https://api.instagram.com/oauth/access_token
//    (client_id, client_secret, grant_type=authorization_code, redirect_uri, code);
//  - short → long-lived token (60 days): GET https://graph.instagram.com/access_token
//    (grant_type=ig_exchange_token, client_secret, access_token);
//  - refresh (token ≥ 24 h old, not expired): GET https://graph.instagram.com/refresh_access_token
//    (grant_type=ig_refresh_token, access_token);
//  - account: GET /me?fields=user_id,username,account_type (user_id is the
//    professional account id used to publish);
//  - publish: POST /<IG_ID>/media (image_url; media_type=STORIES for a story;
//    caption; is_ai_generated) → GET /<container>?fields=status_code until
//    FINISHED → POST /<IG_ID>/media_publish (creation_id) → GET /<media>?fields=permalink;
//  - insights (read only, Etapa 4.1): GET /<MEDIA_ID>/insights?metric=…,
//    GET /<IG_ID>/insights?metric=…&period=day&metric_type=total_value,
//    GET /me?fields=followers_count,follows_count,media_count, and the media
//    lists GET /<IG_ID>/media|stories.
// Permissions, version and metric names: ./instagram-catalog (one source).
// Scope: instagram_business_basic + instagram_business_content_publish +
// instagram_business_manage_insights (the last one is optional for publishing).
// Host graph.instagram.com, version INSTAGRAM_API_VERSION (one constant).
//
// Tokens go in the Authorization header wherever the documentation shows it;
// the token endpoints take them as documented (form body / query). No URL,
// token or raw answer ever goes into an error or a log: failures become a
// PublishingError with a code and the platform's error numbers.

import { PublishingError, type PlatformErrorDetail, type PublishingErrorCode } from '../errors';
import { publicationFormatFor } from '../validation';
import {
  SecretToken,
  type AccountProfile,
  type ConnectedAccount,
  type PublishHooks,
  type PublishingAdapter,
  type PublishInput,
  type PublishResult,
  type TokenGrant,
} from '../types';
import { ACCOUNT_FIELDS, INSTAGRAM_API_VERSION, INSTAGRAM_SCOPES, PUBLISH_PERMISSION } from './instagram-catalog';
import {
  classifyInsightsError,
  InsightsReadError,
  parseAccountCounts,
  parseInsights,
  parseMediaList,
  platformHintOf,
  regainAccessMsOf,
  BUSINESS_USAGE_HEADER,
  type AccountCounts,
  type InsightValue,
  type MediaSummary,
} from './instagram-insights';

export { INSTAGRAM_API_VERSION, INSTAGRAM_SCOPES, PUBLISH_PERMISSION };

const AUTHORIZE_URL = 'https://www.instagram.com/oauth/authorize';
const TOKEN_URL = 'https://api.instagram.com/oauth/access_token';
const GRAPH_HOST = 'https://graph.instagram.com';
const GRAPH_URL = `${GRAPH_HOST}/${INSTAGRAM_API_VERSION}`;

/** Professional accounts only (business or creator). */
const ELIGIBLE_ACCOUNT_TYPES = ['BUSINESS', 'MEDIA_CREATOR', 'CREATOR'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PERMALINK = /^https:\/\/(www\.)?instagram\.com\//;

/** Waits between container status checks (an image is usually ready at once). */
const CONTAINER_POLL_MS = [1000, 2000, 3000, 5000, 5000, 10_000, 10_000, 15_000, 15_000, 20_000];

export type InstagramAdapterConfig = {
  appId: string;
  appSecret: SecretToken;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Per request. */
  timeoutMs?: number;
  now?: () => number;
};

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Some answers wrap the object in {"data": [ … ]}. */
function firstRecord(json: unknown): Json {
  if (isRecord(json) && Array.isArray(json.data) && isRecord(json.data[0])) return json.data[0];
  return isRecord(json) ? json : {};
}

function stringField(record: Json, key: string): string | null {
  const value = record[key];
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function permissionsOf(value: unknown): string[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\s]+/) : [];
  return [...new Set(list.filter((item): item is string => typeof item === 'string' && /^[a-z_]{1,80}$/.test(item)))].slice(0, 20);
}

/** Maps Meta's error numbers (Instagram content publishing error codes) to our codes. */
export function classifyInstagramError(detail: PlatformErrorDetail): { code: PublishingErrorCode; retryable: boolean; containerGone?: boolean } {
  const { code, subcode, status } = detail;
  if (code === 190) return { code: 'token_expired', retryable: false };
  if (code === 10 || (code !== undefined && code >= 200 && code < 300)) return { code: 'missing_permission', retryable: false };
  if (subcode === 2207042) return { code: 'rate_limited', retryable: false };
  if (code === 4 || code === 17 || code === 32 || code === 613) return { code: 'rate_limited', retryable: true };
  if (code === 25 || subcode === 2207050 || subcode === 2207051) return { code: 'account_restricted', retryable: false };
  if (code === 9004 || subcode === 2207052 || subcode === 2207003) return { code: 'media_unreachable', retryable: true };
  if (
    code === 36000 || code === 36001 || code === 36003 ||
    subcode === 2207004 || subcode === 2207005 || subcode === 2207009 || subcode === 2207023
  ) {
    return { code: 'invalid_creative', retryable: false };
  }
  if (code === 36004 || subcode === 2207010 || subcode === 2207040) return { code: 'invalid_caption', retryable: false };
  if (subcode === 2207020 || subcode === 2207008 || subcode === 2207006) return { code: 'meta_error', retryable: true, containerGone: true };
  if (code === -1 || code === -2 || code === 1 || code === 2 || (status !== undefined && status >= 500)) return { code: 'meta_error', retryable: true };
  return { code: 'meta_error', retryable: false };
}

class InstagramApiError extends PublishingError {
  /** The platform's message, for the insights reads only (sanitized there; never enumerable, never logged). */
  #platformMessage: string | null = null;

  constructor(
    code: PublishingErrorCode,
    options: { retryable: boolean; detail?: PlatformErrorDetail },
    /** The answer is unknown (network, timeout, server error): the call may have taken effect. */
    readonly ambiguous: boolean,
    readonly containerGone = false,
  ) {
    super(code, options);
  }

  withPlatformMessage(message: unknown): this {
    this.#platformMessage = typeof message === 'string' ? message : null;
    return this;
  }

  get platformMessage(): string | null {
    return this.#platformMessage;
  }
}

/**
 * Period of an account insights call: [since, until) as instants (sent as Unix
 * seconds). The account collection asks for one local day of the organization
 * (lib/insights/account-policy.ts); how Meta maps these instants to its own
 * days is checked by tests/live/instagram-account-metrics.live.test.ts.
 */
export type AccountInsightsRange = { since: Date; until: Date };

export class InstagramAdapter implements PublishingAdapter {
  readonly platform = 'instagram' as const;
  readonly #config: Required<Omit<InstagramAdapterConfig, 'appSecret'>> & { appSecret: SecretToken };

  constructor(config: InstagramAdapterConfig) {
    this.#config = {
      fetch: config.fetch ?? fetch,
      sleep: config.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      timeoutMs: config.timeoutMs ?? 20_000,
      now: config.now ?? Date.now,
      appId: config.appId,
      appSecret: config.appSecret,
    };
  }

  supports(format: string) {
    return publicationFormatFor(format);
  }

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }): string {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', this.#config.appId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', INSTAGRAM_SCOPES.join(','));
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode({ code, redirectUri }: { code: string; redirectUri: string }): Promise<ConnectedAccount> {
    const short = firstRecord(
      await this.#call(TOKEN_URL, {
        method: 'POST',
        body: new URLSearchParams({
          client_id: this.#config.appId,
          client_secret: this.#config.appSecret.reveal(),
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
          code,
        }),
      }),
    );
    const shortToken = stringField(short, 'access_token');
    if (!shortToken) throw new PublishingError('oauth_failed');
    const permissions = permissionsOf(short.permissions);

    const longUrl = new URL(`${GRAPH_HOST}/access_token`);
    longUrl.searchParams.set('grant_type', 'ig_exchange_token');
    longUrl.searchParams.set('client_secret', this.#config.appSecret.reveal());
    longUrl.searchParams.set('access_token', shortToken);
    const grant = this.#grant(await this.#call(longUrl.toString(), { method: 'GET' }));

    const profile = await this.verify(grant.token);
    if (permissions.length > 0 && !permissions.includes(PUBLISH_PERMISSION)) throw new PublishingError('missing_permission');
    return { ...grant, profile, permissions };
  }

  async verify(token: SecretToken): Promise<AccountProfile> {
    const url = new URL(`${GRAPH_URL}/me`);
    url.searchParams.set('fields', 'user_id,username,account_type');
    const me = firstRecord(await this.#call(url.toString(), { method: 'GET' }, token));
    const externalAccountId = stringField(me, 'user_id');
    const accountName = stringField(me, 'username');
    if (!externalAccountId || !ID.test(externalAccountId) || !accountName) throw new PublishingError('meta_error');
    const accountType = stringField(me, 'account_type');
    if (accountType && !ELIGIBLE_ACCOUNT_TYPES.includes(accountType.toUpperCase())) throw new PublishingError('account_not_eligible');
    return { externalAccountId, accountName: accountName.slice(0, 60), accountType: accountType ? accountType.slice(0, 40) : null };
  }

  async refresh(token: SecretToken): Promise<TokenGrant> {
    const url = new URL(`${GRAPH_HOST}/refresh_access_token`);
    url.searchParams.set('grant_type', 'ig_refresh_token');
    url.searchParams.set('access_token', token.reveal());
    return this.#grant(await this.#call(url.toString(), { method: 'GET' }));
  }

  async publish(input: PublishInput, hooks: PublishHooks): Promise<PublishResult> {
    const { token } = input;
    let containerId: string | null = null;

    // A saved container is checked first: published already → never publish again.
    if (input.existingContainerId) {
      const status = await this.#containerStatus(input.existingContainerId, token).catch((error: unknown) => {
        if (error instanceof InstagramApiError && error.containerGone) return null;
        throw error;
      });
      if (status === 'PUBLISHED') {
        const found = await this.#findPublished(input).catch(() => null);
        return { containerId: input.existingContainerId, mediaId: found?.mediaId ?? null, permalink: found?.permalink ?? null, recovered: true };
      }
      if (status === 'FINISHED' || status === 'IN_PROGRESS') containerId = input.existingContainerId;
    }

    if (!containerId) {
      const body: Json = { image_url: input.imageUrl, is_ai_generated: true };
      if (input.format === 'story_image') body.media_type = 'STORIES';
      else if (input.caption) body.caption = input.caption;
      const created = firstRecord(await this.#call(`${GRAPH_URL}/${input.externalAccountId}/media`, this.#jsonPost(body), token));
      containerId = stringField(created, 'id');
      if (!containerId || !ID.test(containerId)) throw new PublishingError('meta_error');
      // Saved before anything else happens to it.
      await hooks.onContainer(containerId);
      hooks.onStage?.('container_created');
    }

    if ((await this.#waitUntilFinished(containerId, token)) === 'PUBLISHED') {
      const found = await this.#findPublished(input).catch(() => null);
      return { containerId, mediaId: found?.mediaId ?? null, permalink: found?.permalink ?? null, recovered: true };
    }
    hooks.onStage?.('container_ready');

    await hooks.beforePublish();

    let mediaId: string | null;
    try {
      const published = firstRecord(
        await this.#call(`${GRAPH_URL}/${input.externalAccountId}/media_publish`, this.#jsonPost({ creation_id: containerId }), token),
      );
      mediaId = stringField(published, 'id');
      if (!mediaId || !ID.test(mediaId)) mediaId = null;
    } catch (error) {
      // Unknown outcome: the container tells whether it went out.
      if (error instanceof InstagramApiError && error.ambiguous) {
        let status: string | null;
        try {
          status = await this.#containerStatus(containerId, token);
        } catch {
          throw new PublishingError('timeout', { retryable: true, uncertain: true, detail: error.detail });
        }
        if (status === 'PUBLISHED') {
          const found = await this.#findPublished(input).catch(() => null);
          return { containerId, mediaId: found?.mediaId ?? null, permalink: found?.permalink ?? null, recovered: true };
        }
      }
      throw error;
    }
    hooks.onStage?.('published');

    const permalink = mediaId ? await this.#permalink(mediaId, token).catch(() => null) : null;
    return { containerId, mediaId, permalink, recovered: false };
  }

  // ---------------------------------------------------------------------------
  // Insights (read only). Failures become an InsightsReadError (a category and
  // Meta's numbers); nothing here writes anything anywhere.
  // ---------------------------------------------------------------------------

  /** GET /<MEDIA_ID>/insights for the given metrics (names from the catalog). */
  async mediaInsights(token: SecretToken, mediaId: string, metrics: readonly string[], options: { breakdown?: string } = {}): Promise<InsightValue[]> {
    if (!ID.test(mediaId) || metrics.length === 0) throw new InsightsReadError('unknown', {});
    const url = new URL(`${GRAPH_URL}/${mediaId}/insights`);
    url.searchParams.set('metric', metrics.join(','));
    if (options.breakdown) url.searchParams.set('breakdown', options.breakdown);
    return parseInsights(await this.#insightsCall(url, token));
  }

  /** GET /<IG_ID>/insights — totals of the account over whole days. */
  async accountInsights(
    token: SecretToken,
    accountId: string,
    metrics: readonly string[],
    range: AccountInsightsRange,
    options: { breakdown?: string } = {},
  ): Promise<InsightValue[]> {
    if (!ID.test(accountId) || metrics.length === 0) throw new InsightsReadError('unknown', {});
    const url = new URL(`${GRAPH_URL}/${accountId}/insights`);
    url.searchParams.set('metric', metrics.join(','));
    url.searchParams.set('period', 'day');
    url.searchParams.set('metric_type', 'total_value');
    url.searchParams.set('since', String(Math.floor(range.since.getTime() / 1000)));
    url.searchParams.set('until', String(Math.floor(range.until.getTime() / 1000)));
    if (options.breakdown) url.searchParams.set('breakdown', options.breakdown);
    return parseInsights(await this.#insightsCall(url, token));
  }

  /** GET /me?fields=followers_count,follows_count,media_count. */
  async accountCounts(token: SecretToken): Promise<AccountCounts> {
    const url = new URL(`${GRAPH_URL}/me`);
    url.searchParams.set('fields', ACCOUNT_FIELDS.join(','));
    return parseAccountCounts(await this.#insightsCall(url, token));
  }

  /** The account's latest media or live stories (id, type, product type, time). */
  async recentMedia(token: SecretToken, accountId: string, edge: 'media' | 'stories', limit = 10): Promise<MediaSummary[]> {
    if (!ID.test(accountId)) throw new InsightsReadError('unknown', {});
    const url = new URL(`${GRAPH_URL}/${accountId}/${edge}`);
    url.searchParams.set('fields', 'id,media_type,media_product_type,timestamp');
    url.searchParams.set('limit', String(Math.min(Math.max(1, limit), 25)));
    return parseMediaList(await this.#insightsCall(url, token));
  }

  async #insightsCall(url: URL, token: SecretToken): Promise<unknown> {
    try {
      return await this.#call(url.toString(), { method: 'GET' }, token);
    } catch (error) {
      if (error instanceof InstagramApiError) {
        const detail = error.detail ?? {};
        throw new InsightsReadError(classifyInsightsError(detail), detail, error.platformMessage);
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------

  #jsonPost(body: Json): RequestInit {
    return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  }

  #grant(json: unknown): TokenGrant {
    const record = firstRecord(json);
    const value = stringField(record, 'access_token');
    if (!value) throw new PublishingError('oauth_failed');
    const expiresIn = Number(record.expires_in);
    const issuedAt = new Date(this.#config.now());
    return {
      token: new SecretToken(value),
      issuedAt,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(issuedAt.getTime() + expiresIn * 1000) : null,
    };
  }

  async #containerStatus(containerId: string, token: SecretToken): Promise<string | null> {
    const url = new URL(`${GRAPH_URL}/${containerId}`);
    url.searchParams.set('fields', 'status_code');
    const record = firstRecord(await this.#call(url.toString(), { method: 'GET' }, token));
    return stringField(record, 'status_code');
  }

  async #waitUntilFinished(containerId: string, token: SecretToken): Promise<'FINISHED' | 'PUBLISHED'> {
    for (let attempt = 0; ; attempt++) {
      const status = await this.#containerStatus(containerId, token);
      if (status === 'FINISHED' || status === 'PUBLISHED') return status;
      if (status === 'ERROR') throw new PublishingError('meta_error', { retryable: true });
      if (status === 'EXPIRED') throw new InstagramApiError('meta_error', { retryable: true }, false, true);
      if (attempt >= CONTAINER_POLL_MS.length) throw new PublishingError('timeout', { retryable: true });
      await this.#config.sleep(CONTAINER_POLL_MS[attempt]);
    }
  }

  async #permalink(mediaId: string, token: SecretToken): Promise<string | null> {
    const url = new URL(`${GRAPH_URL}/${mediaId}`);
    url.searchParams.set('fields', 'permalink');
    const permalink = stringField(firstRecord(await this.#call(url.toString(), { method: 'GET' }, token)), 'permalink');
    return permalink && PERMALINK.test(permalink) && permalink.length <= 500 ? permalink : null;
  }

  /**
   * The media an earlier attempt published (its container says PUBLISHED but
   * the answer was lost): the account's recent media of that kind, published
   * after the attempt started, with the same caption. Only an unambiguous
   * single match is used.
   */
  async #findPublished(input: PublishInput): Promise<{ mediaId: string; permalink: string | null } | null> {
    const edge = input.format === 'story_image' ? 'stories' : 'media';
    const url = new URL(`${GRAPH_URL}/${input.externalAccountId}/${edge}`);
    url.searchParams.set('fields', 'id,permalink,timestamp,caption');
    url.searchParams.set('limit', '10');
    const json = await this.#call(url.toString(), { method: 'GET' }, input.token);
    const items = isRecord(json) && Array.isArray(json.data) ? json.data.filter(isRecord) : [];
    const since = input.startedAt.getTime() - 5 * 60 * 1000;
    const matches = items.filter((item) => {
      const time = Date.parse(stringField(item, 'timestamp') ?? '');
      if (!Number.isFinite(time) || time < since) return false;
      return input.format === 'story_image' || (stringField(item, 'caption') ?? null) === (input.caption ?? null);
    });
    if (matches.length !== 1) return null;
    const mediaId = stringField(matches[0], 'id');
    if (!mediaId || !ID.test(mediaId)) return null;
    const permalink = stringField(matches[0], 'permalink');
    return { mediaId, permalink: permalink && PERMALINK.test(permalink) ? permalink : null };
  }

  /** One HTTP call; any failure becomes an InstagramApiError without URL, token or raw body. */
  async #call(url: string, init: RequestInit, token?: SecretToken): Promise<unknown> {
    const headers = new Headers(init.headers);
    if (token) headers.set('authorization', `Bearer ${token.reveal()}`);
    let response: Response;
    try {
      response = await this.#config.fetch(url, { ...init, headers, signal: AbortSignal.timeout(this.#config.timeoutMs), cache: 'no-store' });
    } catch (error) {
      const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new InstagramApiError(timeout ? 'timeout' : 'meta_error', { retryable: true }, true);
    }

    const json: unknown = await response.json().catch(() => null);
    const failure = isRecord(json) && isRecord(json.error) ? json.error : null;
    if (response.ok && !failure) return json;

    const detail: PlatformErrorDetail = {
      status: response.status,
      code: typeof failure?.code === 'number' ? failure.code : undefined,
      subcode: typeof failure?.error_subcode === 'number' ? failure.error_subcode : undefined,
      type: typeof failure?.type === 'string' ? failure.type.slice(0, 60) : undefined,
      traceId: typeof failure?.fbtrace_id === 'string' ? failure.fbtrace_id.slice(0, 60) : undefined,
      hint: platformHintOf(failure?.message),
    };
    // Only the number of the rate-limit header is kept (the header itself is never stored or logged).
    const retryAfterMs = regainAccessMsOf(response.headers.get(BUSINESS_USAGE_HEADER));
    if (retryAfterMs !== undefined) detail.retryAfterMs = retryAfterMs;
    // The OAuth endpoint answers {error_type, code, error_message} for a bad code.
    if (!failure && isRecord(json) && typeof json.error_type === 'string') {
      throw new InstagramApiError('oauth_failed', { retryable: false, detail: { ...detail, type: json.error_type.slice(0, 60) } }, false);
    }
    const classified = classifyInstagramError(detail);
    const ambiguous = !failure || response.status >= 500 || (classified.code === 'meta_error' && classified.retryable && !classified.containerGone);
    throw new InstagramApiError(classified.code, { retryable: classified.retryable, detail }, ambiguous, classified.containerGone).withPlatformMessage(failure?.message);
  }
}
