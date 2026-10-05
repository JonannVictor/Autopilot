// Etapa 4.1 — Instagram insights permission and reads, no network and no
// database: the catalog (one source for version, permissions, metrics), the
// OAuth scope, the "Insights ativos / desativados" rule and view, the parsing
// of real answer shapes, the error categories (with the numbers the live spike
// recorded on 2026-10-05) and that no token reaches a URL, an error or a log.

import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { INSTAGRAM_API_VERSION as ADAPTER_VERSION, InstagramAdapter } from '@/lib/publishing/adapters/instagram';
import {
  ACCOUNT_FIELDS,
  accountMetrics,
  confirmedMediaMetrics,
  INSIGHTS_CATALOG,
  INSIGHTS_PERMISSION,
  insightsKindOf,
  INSTAGRAM_API_VERSION,
  INSTAGRAM_SCOPES,
  mediaMetricsOf,
} from '@/lib/publishing/adapters/instagram-catalog';
import {
  classifyInsightsError,
  grantsInsights,
  INSIGHTS_ERROR_MESSAGES,
  InsightsReadError,
  metricStatusFrom,
  parseAccountCounts,
  parseInsights,
  parseMediaList,
  platformHintOf,
  sanitizePlatformMessage,
} from '@/lib/publishing/adapters/instagram-insights';
import { SecretToken, type SocialAccount } from '@/lib/publishing/types';
import { canReadInsights, INSIGHTS_DISABLED_MESSAGE, INSIGHTS_ENABLED_MESSAGE, insightsStateOf, socialAccountView } from '@/lib/publishing/validation';

const NOW = Date.parse('2026-10-05T12:00:00.000Z');
const TOKEN_VALUE = 'IGAAunit-test-token-0123456789abcdefghijklmnop';
const APP_SECRET = 'app-secret-never-in-urls';
const IG_ID = '17841400000000001';
const MEDIA_ID = '18112677050029184';
const BASIC = ['instagram_business_basic', 'instagram_business_content_publish'];
const WITH_INSIGHTS = [...BASIC, 'instagram_business_manage_insights'];

function account(overrides: Partial<SocialAccount> = {}): SocialAccount {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    organizationId: '11111111-1111-4111-8111-111111111111',
    platform: 'instagram',
    externalAccountId: IG_ID,
    accountName: 'hineni.teste',
    accountType: 'BUSINESS',
    status: 'connected',
    permissions: WITH_INSIGHTS,
    connectedAt: '2026-10-01T10:00:00.000Z',
    connectedBy: null,
    expiresAt: '2026-11-30T10:00:00.000Z',
    lastVerifiedAt: '2026-10-01T10:00:00.000Z',
    lastErrorCode: null,
    lastErrorMessage: null,
    tokenRefreshedAt: null,
    tokenRefreshAttemptedAt: null,
    tokenRefreshFailures: 0,
    updatedAt: '2026-10-01T10:00:00.000Z',
    ...overrides,
  };
}

type Call = { method: string; url: URL; headers: Headers };
type Reply = { status?: number; json: unknown };

function adapter(handler: (call: Call) => Reply) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: new URL(String(input)), headers: new Headers(init?.headers) };
    calls.push(call);
    const reply = handler(call);
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof globalThis.fetch;
  const instance = new InstagramAdapter({ appId: '1234567890', appSecret: new SecretToken(APP_SECRET), fetch, sleep: async () => undefined, now: () => NOW });
  return { instance, calls };
}

function noSecretsIn(calls: Call[]) {
  for (const call of calls) {
    expect(call.url.href).not.toContain(TOKEN_VALUE);
    expect(call.url.href).not.toContain(APP_SECRET);
    expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN_VALUE}`);
  }
}

// -----------------------------------------------------------------------------
// Catalog and OAuth scope
// -----------------------------------------------------------------------------

describe('catalog: one source for version, permissions and metrics', () => {
  it('the adapter uses the catalog version and records it with the metrics', () => {
    expect(ADAPTER_VERSION).toBe(INSTAGRAM_API_VERSION);
    expect(INSIGHTS_CATALOG.apiVersion).toBe(INSTAGRAM_API_VERSION);
    expect(INSIGHTS_CATALOG.version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(INSIGHTS_CATALOG.permissions).toEqual(['instagram_business_basic', 'instagram_business_manage_insights']);
  });

  it('asks for the insights permission together with the existing ones', () => {
    expect(INSTAGRAM_SCOPES).toEqual(['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_insights']);
    const { instance } = adapter(() => ({ json: {} }));
    const url = new URL(instance.authorizeUrl({ state: 'nonce-1', redirectUri: 'https://app.example/api/social/instagram/callback' }));
    expect(url.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights');
    // Same official endpoint and the same state as before (no second OAuth flow).
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize');
    expect(url.searchParams.get('state')).toBe('nonce-1');
  });

  it('records what the real spike answered: reposts is not available on a feed image, stories not verified yet', () => {
    expect(confirmedMediaMetrics('feed')).toEqual([
      'reach',
      'views',
      'likes',
      'comments',
      'saved',
      'shares',
      'total_interactions',
      'follows',
      'profile_visits',
      'profile_activity',
    ]);
    expect(INSIGHTS_CATALOG.media.feed.reposts.status).toBe('unavailable');
    expect(confirmedMediaMetrics('story')).toEqual([]);
    expect(mediaMetricsOf('story').map(([name]) => name)).toEqual([
      'reach',
      'views',
      'shares',
      'reposts',
      'follows',
      'profile_visits',
      'profile_activity',
      'link_clicks',
      'replies',
      'navigation',
    ]);
    expect(accountMetrics().every(([, spec]) => spec.status === 'confirmed')).toBe(true);
    expect(ACCOUNT_FIELDS).toEqual(['followers_count', 'follows_count', 'media_count']);
  });

  it('maps media product types to the kinds we read', () => {
    expect(insightsKindOf('FEED')).toBe('feed');
    expect(insightsKindOf('STORY')).toBe('story');
    expect(insightsKindOf('REELS')).toBeNull();
    expect(insightsKindOf('AD')).toBeNull();
    expect(insightsKindOf(undefined)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Permission rule and the settings view
// -----------------------------------------------------------------------------

describe('insights permission rule', () => {
  it('detects the permission in social_accounts.permissions', () => {
    expect(grantsInsights(WITH_INSIGHTS)).toBe(true);
    expect(grantsInsights(BASIC)).toBe(false);
    expect(grantsInsights([])).toBe(false);
    expect(grantsInsights(null)).toBe(false);
    expect(grantsInsights(['instagram_business_manage_insights_extra'])).toBe(false);
    expect(INSIGHTS_PERMISSION).toBe('instagram_business_manage_insights');
  });

  it('connected + permission → enabled; connected without it → disabled', () => {
    expect(insightsStateOf(account(), NOW)).toBe('enabled');
    expect(canReadInsights(account(), NOW)).toBe(true);
    expect(insightsStateOf(account({ permissions: BASIC }), NOW)).toBe('disabled');
    expect(canReadInsights(account({ permissions: BASIC }), NOW)).toBe(false);
    // The OAuth answer did not list permissions: not confirmed → disabled (reconnect).
    expect(insightsStateOf(account({ permissions: [] }), NOW)).toBe('disabled');
  });

  it('not connected, needing a new connection or expired: no insights state (the connection comes first)', () => {
    expect(insightsStateOf(null, NOW)).toBeNull();
    expect(insightsStateOf(account({ status: 'disconnected' }), NOW)).toBeNull();
    expect(insightsStateOf(account({ status: 'needs_reauth' }), NOW)).toBeNull();
    expect(insightsStateOf(account({ expiresAt: '2026-10-01T00:00:00.000Z' }), NOW)).toBeNull();
    expect(canReadInsights(account({ status: 'needs_reauth' }), NOW)).toBe(false);
  });

  it('the view tells the user what to do, with our own text', () => {
    expect(socialAccountView(account(), NOW)).toMatchObject({ state: 'connected', insights: 'enabled', insightsMessage: INSIGHTS_ENABLED_MESSAGE });
    expect(socialAccountView(account({ permissions: BASIC }), NOW)).toMatchObject({
      state: 'connected',
      insights: 'disabled',
      insightsMessage: 'Reconecte o Instagram para permitir que o Autopilot analise o desempenho das publicações.',
    });
    expect(INSIGHTS_DISABLED_MESSAGE).toContain('Reconecte o Instagram');
    expect(socialAccountView(null, NOW)).toMatchObject({ insights: null, insightsMessage: null });
    expect(socialAccountView(account({ status: 'needs_reauth' }), NOW)).toMatchObject({ state: 'action_required', insights: null });
  });

  it('a grant without the insights permission still connects (publishing keeps working)', async () => {
    const { instance } = adapter((call) => {
      if (call.url.hostname === 'api.instagram.com') return { json: { access_token: 'short', user_id: IG_ID, permissions: BASIC.join(',') } };
      if (call.url.pathname === '/access_token') return { json: { access_token: TOKEN_VALUE, expires_in: 5_184_000 } };
      return { json: { user_id: IG_ID, username: 'hineni.teste', account_type: 'BUSINESS' } };
    });
    const connected = await instance.exchangeCode({ code: 'AQB-code', redirectUri: 'https://app.example/cb' });
    expect(connected.permissions).toEqual(BASIC);
    expect(grantsInsights(connected.permissions)).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Parsing real answer shapes
// -----------------------------------------------------------------------------

describe('parsing insights answers', () => {
  it('reads lifetime values (media) and total values with breakdowns (account)', () => {
    const media = parseInsights({
      data: [
        { name: 'reach', period: 'lifetime', values: [{ value: 41 }], title: 'Accounts reached', id: `${MEDIA_ID}/insights/reach/lifetime` },
        { name: 'saved', period: 'lifetime', values: [{ value: 0 }] },
      ],
    });
    expect(media).toEqual([
      { name: 'reach', period: 'lifetime', value: 41, breakdown: null },
      { name: 'saved', period: 'lifetime', value: 0, breakdown: null },
    ]);

    const follows = parseInsights({
      data: [
        {
          name: 'follows_and_unfollows',
          period: 'day',
          total_value: {
            breakdowns: [{ dimension_keys: ['follow_type'], results: [{ dimension_values: ['FOLLOWER'], value: 3 }, { dimension_values: ['NON_FOLLOWER'], value: 1 }] }],
          },
        },
      ],
    });
    expect(follows).toEqual([{ name: 'follows_and_unfollows', period: 'day', value: null, breakdown: { FOLLOWER: 3, NON_FOLLOWER: 1 } }]);
    expect(parseInsights({ data: [{ name: 'reach', period: 'day', total_value: { value: 12 } }] })[0].value).toBe(12);
  });

  it('ignores garbage and never invents a number', () => {
    expect(parseInsights(null)).toEqual([]);
    expect(parseInsights({ data: 'x' })).toEqual([]);
    expect(parseInsights({ data: [{ name: 'Bad Name!', values: [{ value: 1 }] }] })).toEqual([]);
    expect(parseInsights({ data: [{ name: 'reach', values: [{ value: 'many' }] }] })[0].value).toBeNull();
    expect(parseInsights({ data: [{ name: 'reach', values: [] }] })[0].value).toBeNull();
  });

  it('reads follower counts and the media list', () => {
    expect(parseAccountCounts({ followers_count: 161, follows_count: 268, media_count: 6, id: IG_ID })).toEqual({ followersCount: 161, followsCount: 268, mediaCount: 6 });
    expect(parseAccountCounts({})).toEqual({ followersCount: null, followsCount: null, mediaCount: null });
    expect(
      parseMediaList({
        data: [
          { id: MEDIA_ID, media_type: 'IMAGE', media_product_type: 'FEED', timestamp: '2026-09-23T14:54:31+0000' },
          { id: 'not-an-id', media_type: 'IMAGE' },
        ],
      }),
    ).toEqual([{ id: MEDIA_ID, mediaType: 'IMAGE', mediaProductType: 'FEED', timestamp: '2026-09-23T14:54:31+0000' }]);
  });

  it('classifies a metric from a real probe', () => {
    expect(metricStatusFrom({ ok: true, value: 41 })).toBe('confirmed');
    expect(metricStatusFrom({ ok: true, value: 0 })).toBe('confirmed');
    expect(metricStatusFrom({ ok: true, value: null, breakdown: ['FOLLOWER', 'NON_FOLLOWER'] })).toBe('confirmed');
    expect(metricStatusFrom({ ok: true, value: null })).toBe('unverified');
    expect(metricStatusFrom({ ok: false, category: 'metric_unsupported' })).toBe('unavailable');
    // A probe that could not judge the metric leaves it unverified.
    for (const category of ['missing_permission', 'token_invalid', 'insufficient_audience', 'media_unavailable', 'rate_limited', 'temporary'] as const) {
      expect(metricStatusFrom({ ok: false, category })).toBe('unverified');
    }
  });
});

// -----------------------------------------------------------------------------
// Errors (numbers recorded by the live spike, 2026-10-05, v25.0)
// -----------------------------------------------------------------------------

describe('insights error categories', () => {
  it('sorts the answers seen in the real spike', () => {
    // A permission the token does not have: HTTP 403, #10 "Application does not have permission for this action".
    expect(classifyInsightsError({ status: 403, code: 10, type: 'IGApiException' })).toBe('missing_permission');
    // Expired story / deleted media: HTTP 400, #100 subcode 33 "Unsupported get request. Object … does not exist".
    expect(classifyInsightsError({ status: 400, code: 100, subcode: 33, hint: 'object_missing' })).toBe('media_unavailable');
    // A metric the media kind does not offer: HTTP 400, #100 without subcode.
    expect(classifyInsightsError({ status: 400, code: 100, hint: 'invalid_metric' })).toBe('metric_unsupported');
    // An id that never existed: HTTP 500, #2 "An unexpected error has occurred".
    expect(classifyInsightsError({ status: 500, code: 2, type: 'OAuthException' })).toBe('temporary');
  });

  it('sorts the documented cases', () => {
    // Story with fewer than 5 viewers: #10 "Not enough viewers for the media to show insights".
    expect(classifyInsightsError({ status: 400, code: 10, hint: platformHintOf('(#10) Not enough viewers for the media to show insights') })).toBe('insufficient_audience');
    expect(classifyInsightsError({ status: 400, code: 190 })).toBe('token_invalid');
    expect(classifyInsightsError({ status: 400, code: 4 })).toBe('rate_limited');
    expect(classifyInsightsError({ status: 400, code: 200 })).toBe('missing_permission');
    expect(classifyInsightsError({})).toBe('unknown');
  });

  it('has a friendly message for every category', () => {
    expect(INSIGHTS_ERROR_MESSAGES.insufficient_audience).toMatch(/visualizações suficientes/);
    expect(INSIGHTS_ERROR_MESSAGES.media_unavailable).toMatch(/não está mais disponível/);
    expect(INSIGHTS_ERROR_MESSAGES.missing_permission).toMatch(/Reconecte o Instagram/);
    for (const message of Object.values(INSIGHTS_ERROR_MESSAGES)) expect(message).not.toMatch(/token|graph|http/i);
  });

  it('keeps only a label from the platform message, and a sanitized message off the logs', () => {
    expect(platformHintOf("Unsupported get request. Object with ID '18087327707276970' does not exist")).toBe('object_missing');
    expect(platformHintOf('Instagram Insights Media API endpoint does not support the metrics: reposts.')).toBe('invalid_metric');
    expect(platformHintOf(42)).toBeUndefined();
    const sanitized = sanitizePlatformMessage(`Invalid token ${TOKEN_VALUE} see https://developers.facebook.com/docs?access_token=${TOKEN_VALUE}`);
    expect(sanitized).not.toContain(TOKEN_VALUE);
    expect(sanitized).not.toContain('https://');
    expect(sanitizePlatformMessage('x'.repeat(500))!.length).toBeLessThanOrEqual(200);
    expect(sanitizePlatformMessage(undefined)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Adapter reads against a fake fetch
// -----------------------------------------------------------------------------

describe('Instagram adapter: insights reads', () => {
  const token = new SecretToken(TOKEN_VALUE);

  it('reads media insights with the token in the header, never in the URL', async () => {
    const { instance, calls } = adapter(() => ({ json: { data: [{ name: 'reach', period: 'lifetime', values: [{ value: 41 }] }] } }));
    const values = await instance.mediaInsights(token, MEDIA_ID, ['reach', 'views'], { breakdown: 'action_type' });
    expect(values).toEqual([{ name: 'reach', period: 'lifetime', value: 41, breakdown: null }]);
    const [call] = calls;
    expect(call.url.origin + call.url.pathname).toBe(`https://graph.instagram.com/${INSTAGRAM_API_VERSION}/${MEDIA_ID}/insights`);
    expect(Object.fromEntries(call.url.searchParams)).toEqual({ metric: 'reach,views', breakdown: 'action_type' });
    noSecretsIn(calls);
  });

  it('reads account insights over whole days and the follower counts', async () => {
    const { instance, calls } = adapter((call) =>
      call.url.pathname.endsWith('/me')
        ? { json: { followers_count: 161, follows_count: 268, media_count: 6, id: IG_ID } }
        : { json: { data: [{ name: 'reach', period: 'day', total_value: { value: 12 } }] } },
    );
    const since = new Date('2026-09-28T00:00:00.000Z');
    const until = new Date('2026-10-05T00:00:00.000Z');
    expect(await instance.accountInsights(token, IG_ID, ['reach'], { since, until })).toEqual([{ name: 'reach', period: 'day', value: 12, breakdown: null }]);
    expect(Object.fromEntries(calls[0].url.searchParams)).toEqual({
      metric: 'reach',
      period: 'day',
      metric_type: 'total_value',
      since: String(since.getTime() / 1000),
      until: String(until.getTime() / 1000),
    });
    expect(await instance.accountCounts(token)).toEqual({ followersCount: 161, followsCount: 268, mediaCount: 6 });
    expect(calls[1].url.searchParams.get('fields')).toBe('followers_count,follows_count,media_count');
    noSecretsIn(calls);
  });

  it('turns failures into a category without the token, in the error or its JSON', async () => {
    const { instance } = adapter(() => ({
      status: 400,
      json: { error: { message: `Unsupported get request. Object with ID '${MEDIA_ID}' does not exist ${TOKEN_VALUE}`, type: 'IGApiException', code: 100, error_subcode: 33, fbtrace_id: 'trace1' } },
    }));
    const error = (await instance.mediaInsights(token, MEDIA_ID, ['reach']).catch((e: unknown) => e)) as InsightsReadError;
    expect(error).toBeInstanceOf(InsightsReadError);
    expect(error).toMatchObject({ category: 'media_unavailable', detail: { status: 400, code: 100, subcode: 33, hint: 'object_missing', traceId: 'trace1' } });
    expect(error.userMessage).toBe(INSIGHTS_ERROR_MESSAGES.media_unavailable);
    expect(error.platformMessage).toContain('does not exist');
    for (const text of [error.message, JSON.stringify(error), inspect(error), String(error.platformMessage)]) {
      expect(text).not.toContain(TOKEN_VALUE);
    }
    // The raw message is not even enumerable on the error.
    expect(JSON.stringify(error)).not.toContain('does not exist');
  });

  it('refuses ids that are not Instagram ids before any call', async () => {
    const { instance, calls } = adapter(() => ({ json: {} }));
    await expect(instance.mediaInsights(token, '../me', ['reach'])).rejects.toBeInstanceOf(InsightsReadError);
    await expect(instance.accountInsights(token, 'x/y', ['reach'], { since: new Date(), until: new Date() })).rejects.toBeInstanceOf(InsightsReadError);
    await expect(instance.mediaInsights(token, MEDIA_ID, [])).rejects.toBeInstanceOf(InsightsReadError);
    expect(calls).toHaveLength(0);
  });
});
