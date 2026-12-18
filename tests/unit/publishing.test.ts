// Publishing Engine, no network and no database: token encryption, the OAuth
// state, the platform limits and the checklist, the Instagram adapter against
// a fake fetch (endpoints, order of the calls, idempotency, error mapping, no
// secret in URLs/errors) and the service with an in-memory store.

import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { classifyInstagramError, INSTAGRAM_API_VERSION, InstagramAdapter } from '@/lib/publishing/adapters/instagram';
import { createOAuthState, decryptToken, deriveKeys, encryptToken, verifyOAuthState } from '@/lib/publishing/crypto';
import { PublishingError, publishingErrorMessage } from '@/lib/publishing/errors';
import type { AttemptRecord } from '@/lib/publishing/repository';
import { checkPublishable, connectAccount, runPublication, verifyAccount, type PublishingDeps } from '@/lib/publishing/service';
import { SecretToken, type Publication, type PublishingAdapter, type SocialAccount } from '@/lib/publishing/types';
import {
  captionFor,
  captionStats,
  creativeFileProblem,
  parseOAuthCallback,
  publicationFormatFor,
  publicationView,
  publishChecklist,
  socialAccountView,
} from '@/lib/publishing/validation';
import type { PublishingReadiness } from '@/lib/creative/readiness';

const MASTER = Buffer.alloc(32, 7).toString('base64');
const keys = deriveKeys(MASTER)!;
const OTHER_KEYS = deriveKeys(Buffer.alloc(32, 9).toString('base64'))!;
const ORG = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const owner = { socialAccountId: ACCOUNT_ID, organizationId: ORG };
const TOKEN_VALUE = 'IGQVJ-secret-token-value-123';
const APP_SECRET = 'app-secret-value-xyz';

// -----------------------------------------------------------------------------
// Crypto
// -----------------------------------------------------------------------------

describe('token encryption (AES-256-GCM)', () => {
  it('derives keys only from a 32-byte base64 master key', () => {
    expect(deriveKeys(undefined)).toBeNull();
    expect(deriveKeys('')).toBeNull();
    expect(deriveKeys(Buffer.alloc(16).toString('base64'))).toBeNull();
    expect(keys.encryption).toHaveLength(32);
    expect(keys.state).toHaveLength(32);
    expect(keys.encryption.equals(keys.state)).toBe(false);
  });

  it('round-trips and never stores the token in clear', () => {
    const sealed = encryptToken(new SecretToken(TOKEN_VALUE), owner, keys);
    expect(JSON.stringify(sealed)).not.toContain(TOKEN_VALUE);
    expect(Buffer.from(sealed.ciphertext, 'base64').toString('utf8')).not.toContain(TOKEN_VALUE);
    expect(decryptToken(sealed, owner, keys).reveal()).toBe(TOKEN_VALUE);
    // A new IV every time.
    expect(encryptToken(new SecretToken(TOKEN_VALUE), owner, keys).iv).not.toBe(sealed.iv);
  });

  it('is bound to its account and organization, its key and its content', () => {
    const sealed = encryptToken(new SecretToken(TOKEN_VALUE), owner, keys);
    expect(() => decryptToken(sealed, { ...owner, socialAccountId: '33333333-3333-4333-8333-333333333333' }, keys)).toThrow();
    expect(() => decryptToken(sealed, { ...owner, organizationId: '44444444-4444-4444-8444-444444444444' }, keys)).toThrow();
    expect(() => decryptToken(sealed, owner, OTHER_KEYS)).toThrow();
    const tampered = Buffer.from(sealed.ciphertext, 'base64');
    tampered[0] ^= 1;
    expect(() => decryptToken({ ...sealed, ciphertext: tampered.toString('base64') }, owner, keys)).toThrow();
    expect(() => decryptToken({ ...sealed, keyVersion: 2 }, owner, keys)).toThrow();
  });

  it('SecretToken never prints itself', () => {
    const token = new SecretToken(TOKEN_VALUE);
    expect(String(token)).toBe('[redacted]');
    expect(`${token}`).toBe('[redacted]');
    expect(JSON.stringify({ token })).toBe('{"token":"[redacted]"}');
    expect(inspect({ token })).not.toContain(TOKEN_VALUE);
  });
});

describe('OAuth state', () => {
  const input = { organizationId: ORG, userId: '55555555-5555-4555-8555-555555555555' };

  it('accepts the signed cookie with its own nonce, before it expires', () => {
    const { state, cookie } = createOAuthState(input, keys, 1_000);
    expect(state.nonce.length).toBeGreaterThanOrEqual(40);
    expect(verifyOAuthState(cookie, state.nonce, keys, 2_000)).toEqual(state);
  });

  it('rejects a missing, foreign, tampered, expired or re-signed state', () => {
    const { state, cookie } = createOAuthState(input, keys, 1_000);
    expect(verifyOAuthState(null, state.nonce, keys, 2_000)).toBeNull();
    expect(verifyOAuthState(cookie, null, keys, 2_000)).toBeNull();
    expect(verifyOAuthState(cookie, 'another-state', keys, 2_000)).toBeNull();
    expect(verifyOAuthState(cookie, state.nonce, keys, state.expiresAt + 1)).toBeNull();
    expect(verifyOAuthState(cookie, state.nonce, OTHER_KEYS, 2_000)).toBeNull();
    // Another organization in the payload, old signature.
    const [payload, signature] = cookie.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), organizationId: 'x' })).toString('base64url');
    expect(verifyOAuthState(`${forged}.${signature}`, state.nonce, keys, 2_000)).toBeNull();
    expect(verifyOAuthState('garbage', state.nonce, keys, 2_000)).toBeNull();
    expect(verifyOAuthState('.sig', state.nonce, keys, 2_000)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// Validation
// -----------------------------------------------------------------------------

describe('formats, limits and the callback query', () => {
  it('publishes post and story only', () => {
    expect(publicationFormatFor('post')).toBe('feed_image');
    expect(publicationFormatFor('story')).toBe('story_image');
    expect(publicationFormatFor('reel')).toBeNull();
    expect(publicationFormatFor('carousel')).toBeNull();
  });

  it('keeps the approved caption exactly and checks the platform limits', () => {
    const caption = 'Texto aprovado.\n\nSaiba mais no link da bio. #marca @parceiro';
    expect(captionFor('feed_image', caption)).toEqual({ caption });
    expect(captionFor('story_image', caption)).toEqual({ caption: null });
    expect(captionFor('feed_image', 'a'.repeat(2200))).toEqual({ caption: 'a'.repeat(2200) });
    expect(captionFor('feed_image', 'a'.repeat(2201))).toEqual({ error: 'invalid_caption' });
    const tags = Array.from({ length: 31 }, (_, i) => `#tag${i}`).join(' ');
    expect(captionStats(tags).hashtags).toBe(31);
    expect(captionFor('feed_image', tags)).toEqual({ error: 'invalid_caption' });
    const mentions = Array.from({ length: 21 }, (_, i) => `@user${i}`).join(' ');
    expect(captionFor('feed_image', mentions)).toEqual({ error: 'invalid_caption' });
    expect(captionStats('email@dominio.com e R&#38;D').mentions).toBe(0);
  });

  it('accepts only a JPEG within the size and aspect limits', () => {
    const ok = { mimeType: 'image/jpeg', byteSize: 500_000, width: 1024, height: 1280, storagePath: 'x.jpg' };
    expect(creativeFileProblem(ok, 'feed_image')).toBeNull();
    expect(creativeFileProblem({ ...ok, width: 1008, height: 1792 }, 'story_image')).toBeNull();
    expect(creativeFileProblem({ ...ok, width: 1008, height: 1792 }, 'feed_image')).toBe('invalid_creative');
    expect(creativeFileProblem({ ...ok, mimeType: 'image/png' }, 'feed_image')).toBe('invalid_creative');
    expect(creativeFileProblem({ ...ok, byteSize: 8 * 1024 * 1024 + 1 }, 'feed_image')).toBe('invalid_creative');
    expect(creativeFileProblem({ ...ok, storagePath: null }, 'feed_image')).toBe('invalid_creative');
  });

  it('reads the callback query and strips "#_"', () => {
    expect(parseOAuthCallback(new URLSearchParams('code=AQBx-hBsH3abc#_&state=s1'))).toEqual({ code: 'AQBx-hBsH3abc', state: 's1', error: null });
    expect(parseOAuthCallback(new URLSearchParams('error=access_denied&error_reason=user_denied&state=s1'))).toEqual({ code: null, state: 's1', error: 'access_denied' });
    expect(parseOAuthCallback(new URLSearchParams('code=<script>&state=s1')).code).toBeNull();
  });
});

function account(overrides: Partial<SocialAccount> = {}): SocialAccount {
  return {
    id: ACCOUNT_ID,
    organizationId: ORG,
    platform: 'instagram',
    externalAccountId: '17841400000000001',
    accountName: 'hineni.teste',
    accountType: 'BUSINESS',
    status: 'connected',
    permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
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

const NOW = Date.parse('2026-10-02T12:00:00.000Z');

describe('views and checklist', () => {
  it('shows the connection state without secrets', () => {
    expect(socialAccountView(null, NOW).state).toBe('not_connected');
    expect(socialAccountView(account({ status: 'disconnected' }), NOW).state).toBe('not_connected');
    expect(socialAccountView(account(), NOW)).toMatchObject({ state: 'connected', accountName: 'hineni.teste', message: null, tokenState: 'valid', tokenDaysLeft: 58 });
    expect(socialAccountView(account({ expiresAt: '2026-10-09T12:00:00.000Z' }), NOW)).toMatchObject({ state: 'connected', tokenState: 'renewal_due', tokenDaysLeft: 7 });
    expect(socialAccountView(account({ status: 'needs_reauth' }), NOW).tokenState).toBe('reauth_required');
    expect(socialAccountView(null, NOW).tokenState).toBeNull();
    expect(socialAccountView(account({ expiresAt: '2026-10-01T00:00:00.000Z' }), NOW)).toMatchObject({ state: 'action_required', message: publishingErrorMessage('token_expired') });
    expect(socialAccountView(account({ status: 'needs_reauth', lastErrorCode: 'missing_permission' }), NOW)).toMatchObject({
      state: 'action_required',
      message: publishingErrorMessage('missing_permission'),
    });
  });

  const readiness = (ok: boolean): PublishingReadiness => ({
    ready: ok,
    missing: ok ? [] : ['x'],
    checks: [
      { key: 'content_approved', ok: true, label: 'Conteúdo aprovado' },
      { key: 'creative_approved', ok, label: ok ? 'Criativo atual aprovado' : 'Aprovar o criativo atual' },
      { key: 'creative_up_to_date', ok: true, label: 'ok' },
    ],
  });

  it('enables "Publicar agora" only with everything in place, and says why not', () => {
    const connected = socialAccountView(account(), NOW);
    const ready = publishChecklist({ contentStatus: 'approved', contentType: 'post', readiness: readiness(true), account: connected, canPublish: true });
    expect(ready).toMatchObject({ ready: true, blockedReason: null });
    expect(ready.checks.map((check) => check.key)).toEqual(['content_approved', 'creative_approved', 'account_connected', 'format_supported']);

    expect(publishChecklist({ contentStatus: 'draft', contentType: 'post', readiness: readiness(true), account: connected, canPublish: true }).blockedReason).toBe(
      'Falta: aprovar o conteúdo.',
    );
    expect(publishChecklist({ contentStatus: 'approved', contentType: 'post', readiness: readiness(false), account: connected, canPublish: true }).blockedReason).toBe(
      'Falta: aprovar o criativo atual.',
    );
    expect(
      publishChecklist({ contentStatus: 'approved', contentType: 'post', readiness: readiness(true), account: socialAccountView(null), canPublish: true }).blockedReason,
    ).toBe('Falta: conectar o Instagram em Configurações.');
    expect(publishChecklist({ contentStatus: 'approved', contentType: 'reel', readiness: readiness(true), account: connected, canPublish: true }).ready).toBe(false);
    expect(publishChecklist({ contentStatus: 'approved', contentType: 'reel', readiness: readiness(false), account: connected, canPublish: true }).blockedReason).toBe(
      'Falta: formato ainda não publicável (só post e story com imagem única).',
    );
    const member = publishChecklist({ contentStatus: 'approved', contentType: 'post', readiness: readiness(true), account: connected, canPublish: false });
    expect(member).toMatchObject({ ready: true, blockedReason: 'Somente proprietários e administradores podem publicar.' });
  });
});

// -----------------------------------------------------------------------------
// checkPublishable
// -----------------------------------------------------------------------------

function publication(overrides: Partial<Publication> = {}): Publication {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    organizationId: ORG,
    contentId: '77777777-7777-4777-8777-777777777777',
    creativeId: '88888888-8888-4888-8888-888888888888',
    socialAccountId: ACCOUNT_ID,
    platform: 'instagram',
    format: 'feed_image',
    status: 'publishing',
    scheduledFor: null,
    nextRetryAt: null,
    startedAt: new Date(NOW).toISOString(),
    completedAt: null,
    containerId: null,
    mediaId: null,
    frameMediaIds: [],
    permalink: null,
    accountName: null,
    externalAccountId: null,
    attempts: 1,
    lastErrorCode: null,
    lastErrorMessage: null,
    lockedAt: new Date(NOW).toISOString(),
    lockToken: '99999999-9999-4999-8999-999999999999',
    requestedBy: null,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

const content = { id: '77777777-7777-4777-8777-777777777777', status: 'approved' as const, format: 'post', caption: 'Legenda aprovada.', fingerprint: 'abc123abc123abc1' };
const creative = {
  id: '88888888-8888-4888-8888-888888888888',
  contentId: content.id,
  status: 'approved',
  isCurrent: true,
  preset: 'feed_portrait',
  sourceFingerprint: content.fingerprint,
  mimeType: 'image/jpeg',
  byteSize: 400_000,
  width: 1024,
  height: 1280,
  storagePath: `${ORG}/${content.id}/v1-x.jpg`,
};

function reason(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof PublishingError ? error.code : 'other';
  }
}

describe('checkPublishable', () => {
  it('returns the plan with the exact caption', () => {
    expect(checkPublishable({ content, creative, account: account(), existing: null, now: NOW })).toMatchObject({ format: 'feed_image', caption: 'Legenda aprovada.' });
  });

  it('refuses every case that must not publish', () => {
    const base = { content, creative, account: account(), existing: null, now: NOW };
    expect(reason(() => checkPublishable({ ...base, existing: publication({ status: 'published', mediaId: '1' }) }))).toBe('already_published');
    expect(reason(() => checkPublishable({ ...base, existing: publication() }))).toBe('in_progress');
    // A stale attempt can be taken over.
    expect(reason(() => checkPublishable({ ...base, existing: publication({ lockedAt: new Date(NOW - 11 * 60_000).toISOString() }) }))).toBeNull();
    expect(reason(() => checkPublishable({ ...base, existing: publication({ status: 'failed', lastErrorCode: 'meta_error' }) }))).toBeNull();
    expect(reason(() => checkPublishable({ ...base, content: { ...content, status: 'draft' } }))).toBe('content_not_approved');
    expect(reason(() => checkPublishable({ ...base, content: { ...content, format: 'reel' } }))).toBe('unsupported_format');
    expect(reason(() => checkPublishable({ ...base, creative: null }))).toBe('creative_not_approved');
    expect(reason(() => checkPublishable({ ...base, creative: { ...creative, status: 'ready' } }))).toBe('creative_not_approved');
    expect(reason(() => checkPublishable({ ...base, creative: { ...creative, isCurrent: false } }))).toBe('creative_not_approved');
    expect(reason(() => checkPublishable({ ...base, creative: { ...creative, contentId: 'other' } }))).toBe('creative_not_approved');
    expect(reason(() => checkPublishable({ ...base, creative: { ...creative, sourceFingerprint: 'ffff0000ffff0000' } }))).toBe('creative_outdated');
    expect(reason(() => checkPublishable({ ...base, creative: { ...creative, preset: 'story' } }))).toBe('invalid_creative');
    expect(reason(() => checkPublishable({ ...base, creative: { ...creative, byteSize: 9 * 1024 * 1024 } }))).toBe('invalid_creative');
    expect(reason(() => checkPublishable({ ...base, content: { ...content, caption: 'x'.repeat(2201) } }))).toBe('invalid_caption');
    expect(reason(() => checkPublishable({ ...base, account: null }))).toBe('account_disconnected');
    expect(reason(() => checkPublishable({ ...base, account: account({ status: 'disconnected' }) }))).toBe('account_disconnected');
    expect(reason(() => checkPublishable({ ...base, account: account({ status: 'needs_reauth', lastErrorCode: 'missing_permission' }) }))).toBe('missing_permission');
    expect(reason(() => checkPublishable({ ...base, account: account({ expiresAt: '2026-10-01T00:00:00.000Z' }) }))).toBe('token_expired');
  });

  it('publishes a story without caption', () => {
    const story = checkPublishable({
      content: { ...content, format: 'story', caption: null },
      creative: { ...creative, preset: 'story', width: 1008, height: 1792 },
      account: account(),
      existing: null,
      now: NOW,
    });
    expect(story).toMatchObject({ format: 'story_image', caption: null });
  });

  it('shows a stale attempt as interrupted', () => {
    const view = publicationView(publication({ lockedAt: new Date(NOW - 11 * 60_000).toISOString() }), NOW);
    expect(view).toMatchObject({ status: 'failed', stage: 'failed', errorCode: 'timeout' });
    expect(publicationView(publication({ containerId: '123' }), NOW).stage).toBe('publishing');
    expect(publicationView(publication(), NOW).stage).toBe('uploading');
  });
});

// -----------------------------------------------------------------------------
// Instagram adapter against a fake fetch
// -----------------------------------------------------------------------------

type Call = { method: string; url: URL; headers: Headers; body: string | null };
type Reply = { status?: number; json: unknown } | Error;

function fakeFetch(handler: (call: Call) => Reply) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      url: new URL(String(input)),
      headers: new Headers(init?.headers),
      body: init?.body === undefined || init?.body === null ? null : String(init.body),
    };
    calls.push(call);
    const reply = handler(call);
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.json), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

function adapter(handler: (call: Call) => Reply) {
  const fake = fakeFetch(handler);
  const instance = new InstagramAdapter({
    appId: '1234567890',
    appSecret: new SecretToken(APP_SECRET),
    fetch: fake.fn,
    sleep: async () => undefined,
    now: () => NOW,
  });
  return { instance, calls: fake.calls };
}

const GRAPH = `https://graph.instagram.com/${INSTAGRAM_API_VERSION}`;
const IG_ID = '17841400000000001';

function noSecrets(calls: Call[]) {
  for (const call of calls) {
    // The token goes in the header on Graph calls (not in the URL), except where the docs require the query.
    if (call.url.pathname.endsWith('/access_token') || call.url.pathname.endsWith('/refresh_access_token')) continue;
    expect(call.url.href).not.toContain(TOKEN_VALUE);
    expect(call.url.href).not.toContain(APP_SECRET);
  }
}

describe('Instagram adapter: OAuth', () => {
  it('builds the official authorize URL with the current scopes', () => {
    const { instance } = adapter(() => ({ json: {} }));
    const url = new URL(instance.authorizeUrl({ state: 'nonce-1', redirectUri: 'https://app.example/api/social/instagram/callback' }));
    expect(url.origin + url.pathname).toBe('https://www.instagram.com/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: '1234567890',
      redirect_uri: 'https://app.example/api/social/instagram/callback',
      response_type: 'code',
      scope: 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_insights',
      state: 'nonce-1',
    });
  });

  it('exchanges the code for a long-lived token and reads the professional account', async () => {
    const { instance, calls } = adapter((call) => {
      if (call.url.href === 'https://api.instagram.com/oauth/access_token') {
        return { json: { data: [{ access_token: 'short-token', user_id: IG_ID, permissions: 'instagram_business_basic,instagram_business_content_publish' }] } };
      }
      if (call.url.pathname === '/access_token') return { json: { access_token: TOKEN_VALUE, token_type: 'bearer', expires_in: 5_184_000 } };
      if (call.url.pathname === `/${INSTAGRAM_API_VERSION}/me`) return { json: { data: [{ user_id: IG_ID, username: 'hineni.teste', account_type: 'BUSINESS' }] } };
      throw new Error(`unexpected ${call.url.href}`);
    });
    const connected = await instance.exchangeCode({ code: 'AQB-code', redirectUri: 'https://app.example/cb' });
    expect(connected.token.reveal()).toBe(TOKEN_VALUE);
    expect(connected.expiresAt?.getTime()).toBe(NOW + 5_184_000_000);
    expect(connected.profile).toEqual({ externalAccountId: IG_ID, accountName: 'hineni.teste', accountType: 'BUSINESS' });
    expect(connected.permissions).toEqual(['instagram_business_basic', 'instagram_business_content_publish']);

    const [exchange, long, me] = calls;
    expect(exchange.method).toBe('POST');
    expect(Object.fromEntries(new URLSearchParams(exchange.body ?? ''))).toEqual({
      client_id: '1234567890',
      client_secret: APP_SECRET,
      grant_type: 'authorization_code',
      redirect_uri: 'https://app.example/cb',
      code: 'AQB-code',
    });
    expect(long.url.searchParams.get('grant_type')).toBe('ig_exchange_token');
    expect(long.url.searchParams.get('access_token')).toBe('short-token');
    expect(me.url.searchParams.get('fields')).toBe('user_id,username,account_type');
    expect(me.headers.get('authorization')).toBe(`Bearer ${TOKEN_VALUE}`);
    noSecrets([me]);
  });

  it('refuses a grant without the publishing permission and a personal account', async () => {
    const handler = (permissions: string, accountType: string) => (call: Call): Reply => {
      if (call.url.hostname === 'api.instagram.com') return { json: { access_token: 'short', user_id: IG_ID, permissions } };
      if (call.url.pathname === '/access_token') return { json: { access_token: TOKEN_VALUE, expires_in: 100 } };
      return { json: { user_id: IG_ID, username: 'x', account_type: accountType } };
    };
    await expect(adapter(handler('instagram_business_basic', 'BUSINESS')).instance.exchangeCode({ code: 'c0000000000', redirectUri: 'r' })).rejects.toMatchObject({
      code: 'missing_permission',
    });
    await expect(
      adapter(handler('instagram_business_basic,instagram_business_content_publish', 'PERSONAL')).instance.exchangeCode({ code: 'c0000000000', redirectUri: 'r' }),
    ).rejects.toMatchObject({ code: 'account_not_eligible' });
  });

  it('turns platform errors into codes without leaking the answer', async () => {
    const { instance } = adapter(() => ({ status: 400, json: { error: { message: `Invalid token ${TOKEN_VALUE}`, type: 'OAuthException', code: 190, fbtrace_id: 'trace1' } } }));
    const error = await instance.verify(new SecretToken(TOKEN_VALUE)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PublishingError);
    expect(error).toMatchObject({ code: 'token_expired', detail: { code: 190, traceId: 'trace1', status: 400 } });
    expect(String((error as Error).message)).not.toContain(TOKEN_VALUE);
    expect(JSON.stringify(error)).not.toContain(TOKEN_VALUE);
  });

  it('maps the documented publishing errors', () => {
    expect(classifyInstagramError({ code: 190 }).code).toBe('token_expired');
    expect(classifyInstagramError({ code: 10 }).code).toBe('missing_permission');
    expect(classifyInstagramError({ code: 200 }).code).toBe('missing_permission');
    expect(classifyInstagramError({ code: 9, subcode: 2207042 })).toEqual({ code: 'rate_limited', retryable: false });
    expect(classifyInstagramError({ code: 25, subcode: 2207050 }).code).toBe('account_restricted');
    expect(classifyInstagramError({ code: 9004, subcode: 2207052 })).toEqual({ code: 'media_unreachable', retryable: true });
    expect(classifyInstagramError({ code: 36003, subcode: 2207009 }).code).toBe('invalid_creative');
    expect(classifyInstagramError({ code: 36004, subcode: 2207010 }).code).toBe('invalid_caption');
    expect(classifyInstagramError({ code: -2, subcode: 2207020 })).toMatchObject({ code: 'meta_error', containerGone: true });
    expect(classifyInstagramError({ code: -1, subcode: 2207001 })).toEqual({ code: 'meta_error', retryable: true });
    expect(classifyInstagramError({ status: 503 })).toEqual({ code: 'meta_error', retryable: true });
  });
});

describe('Instagram adapter: publish', () => {
  const input = {
    token: new SecretToken(TOKEN_VALUE),
    externalAccountId: IG_ID,
    imageUrl: 'https://storage.example/creatives/a.jpg?token=signed',
    caption: 'Legenda aprovada. #marca',
    format: 'feed_image' as const,
    existingContainerId: null,
    startedAt: new Date(NOW),
  };

  function hooks(events: string[], beforePublish: () => Promise<void> = async () => undefined) {
    return {
      onContainer: async (id: string) => {
        events.push(`saved:${id}`);
      },
      beforePublish: async () => {
        events.push('check');
        await beforePublish();
      },
    };
  }

  function publishing(statuses: string[], extra: (call: Call) => Reply | null = () => null) {
    const events: string[] = [];
    const queue = [...statuses];
    const { instance, calls } = adapter((call) => {
      const custom = extra(call);
      if (custom) return custom;
      if (call.method === 'POST' && call.url.pathname === `/${INSTAGRAM_API_VERSION}/${IG_ID}/media`) {
        events.push('create');
        return { json: { id: '900' } };
      }
      if (call.method === 'GET' && call.url.searchParams.get('fields') === 'status_code') {
        events.push('status');
        return { json: { status_code: queue.length > 1 ? queue.shift() : queue[0] } };
      }
      if (call.method === 'POST' && call.url.pathname.endsWith('/media_publish')) {
        events.push('publish');
        return { json: { id: '555' } };
      }
      if (call.url.searchParams.get('fields') === 'permalink') return { json: { permalink: 'https://www.instagram.com/p/ABC123/' } };
      throw new Error(`unexpected ${call.method} ${call.url.href}`);
    });
    return { instance, calls, events };
  }

  it('creates the container, saves it, waits, checks again and publishes', async () => {
    const { instance, calls, events } = publishing(['IN_PROGRESS', 'FINISHED']);
    const result = await instance.publish(input, hooks(events));
    expect(result).toEqual({ containerId: '900', mediaId: '555', permalink: 'https://www.instagram.com/p/ABC123/', recovered: false });
    expect(events).toEqual(['create', 'saved:900', 'status', 'status', 'check', 'publish']);

    const create = calls[0];
    expect(create.url.href).toBe(`${GRAPH}/${IG_ID}/media`);
    expect(JSON.parse(create.body ?? '{}')).toEqual({ image_url: input.imageUrl, caption: input.caption, is_ai_generated: true });
    const publish = calls.find((call) => call.url.pathname.endsWith('/media_publish'))!;
    expect(JSON.parse(publish.body ?? '{}')).toEqual({ creation_id: '900' });
    for (const call of calls) expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN_VALUE}`);
    noSecrets(calls);
  });

  it('publishes a story with media_type STORIES and no caption', async () => {
    const { instance, calls, events } = publishing(['FINISHED']);
    await instance.publish({ ...input, format: 'story_image', caption: null }, hooks(events));
    expect(JSON.parse(calls[0].body ?? '{}')).toEqual({ image_url: input.imageUrl, media_type: 'STORIES', is_ai_generated: true });
  });

  it('never publishes again a container that is already published', async () => {
    const { instance, events } = publishing(['PUBLISHED'], (call) =>
      call.url.pathname.endsWith(`/${IG_ID}/media`) && call.method === 'GET'
        ? { json: { data: [{ id: '777', permalink: 'https://www.instagram.com/p/OLD/', timestamp: new Date(NOW + 1000).toISOString(), caption: input.caption }] } }
        : null,
    );
    const result = await instance.publish({ ...input, existingContainerId: '900' }, hooks(events));
    expect(result).toEqual({ containerId: '900', mediaId: '777', permalink: 'https://www.instagram.com/p/OLD/', recovered: true });
    expect(events).not.toContain('publish');
    expect(events).not.toContain('create');
  });

  it('reuses a finished container and replaces an expired one', async () => {
    const reused = publishing(['FINISHED']);
    await reused.instance.publish({ ...input, existingContainerId: '900' }, hooks(reused.events));
    expect(reused.events).toEqual(['status', 'status', 'check', 'publish']);

    const expired = publishing(['EXPIRED', 'FINISHED']);
    await expired.instance.publish({ ...input, existingContainerId: '800' }, hooks(expired.events));
    expect(expired.events).toEqual(['status', 'create', 'saved:900', 'status', 'check', 'publish']);
  });

  it('stops before the final call when the last check fails', async () => {
    const { instance, events } = publishing(['FINISHED']);
    await expect(instance.publish(input, hooks(events, async () => Promise.reject(new PublishingError('content_changed'))))).rejects.toMatchObject({
      code: 'content_changed',
    });
    expect(events).not.toContain('publish');
  });

  it('recovers a publish whose answer was lost, and says "uncertain" when it cannot ask', async () => {
    let publishCalls = 0;
    const lost = publishing(['FINISHED'], (call) => {
      if (call.url.pathname.endsWith('/media_publish')) {
        publishCalls++;
        return new TypeError('fetch failed');
      }
      if (call.method === 'GET' && call.url.searchParams.get('fields') === 'status_code' && publishCalls > 0) return { json: { status_code: 'PUBLISHED' } };
      if (call.method === 'GET' && call.url.pathname.endsWith(`/${IG_ID}/media`)) return { json: { data: [] } };
      return null;
    });
    await expect(lost.instance.publish(input, hooks(lost.events))).resolves.toMatchObject({ containerId: '900', mediaId: null, recovered: true });
    expect(publishCalls).toBe(1);

    let down = false;
    const unknown = publishing(['FINISHED'], (call) => {
      if (call.url.pathname.endsWith('/media_publish')) {
        down = true;
        return new TypeError('fetch failed');
      }
      if (down) return new TypeError('fetch failed');
      return null;
    });
    await expect(unknown.instance.publish(input, hooks(unknown.events))).rejects.toMatchObject({ code: 'timeout', uncertain: true });
  });

  it('gives up waiting with a retryable timeout and keeps the container', async () => {
    const { instance, events } = publishing(['IN_PROGRESS']);
    await expect(instance.publish(input, hooks(events))).rejects.toMatchObject({ code: 'timeout', retryable: true });
    expect(events[1]).toBe('saved:900');
    expect(events).not.toContain('publish');
  });
});

// -----------------------------------------------------------------------------
// Service with an in-memory store
// -----------------------------------------------------------------------------

function memoryDeps(fakeAdapter: Partial<PublishingAdapter>, options: { tokenIssuedAt?: string; still?: boolean; completeFails?: boolean } = {}) {
  const logs: string[] = [];
  const state = {
    token: encryptToken(new SecretToken(TOKEN_VALUE), owner, keys) as ReturnType<typeof encryptToken> | null,
    tokenIssuedAt: options.tokenIssuedAt ?? new Date(NOW - 2 * 86_400_000).toISOString(),
    account: account(),
    publication: publication(),
    savedTokens: 0,
    attempts: [] as AttemptRecord[],
  };
  const deps: PublishingDeps = {
    adapter: { platform: 'instagram', supports: publicationFormatFor, ...fakeAdapter } as PublishingAdapter,
    keys,
    store: {
      loadToken: async () => (state.token ? { ...state.token, issuedAt: state.tokenIssuedAt, expiresAt: state.account.expiresAt } : null),
      saveToken: async (tokenOwner, grant) => {
        state.token = encryptToken(grant.token, tokenOwner, keys);
        state.savedTokens++;
      },
      saveAccount: async (input) => {
        state.account = account({ externalAccountId: input.profile.externalAccountId, accountName: input.profile.accountName, permissions: input.permissions });
        return state.account;
      },
      updateAccount: async (_owner, update) => {
        state.account = {
          ...state.account,
          ...(update.status ? { status: update.status } : {}),
          ...(update.lastError !== undefined ? { lastErrorCode: update.lastError?.code ?? null, lastErrorMessage: update.lastError?.message ?? null } : {}),
          ...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt?.toISOString() ?? null } : {}),
          ...(update.tokenRefreshedAt ? { tokenRefreshedAt: update.tokenRefreshedAt.toISOString() } : {}),
          ...(update.tokenRefreshFailures !== undefined ? { tokenRefreshFailures: update.tokenRefreshFailures } : {}),
        };
        return state.account;
      },
      saveContainer: async (_held, containerId) => {
        state.publication = { ...state.publication, containerId };
      },
      saveFrameProgress: async (_held, progress) => {
        state.publication = { ...state.publication, frameMediaIds: progress.frameMediaIds, permalink: progress.permalink, containerId: null };
      },
      complete: async (_held, done) => {
        if (options.completeFails) throw new Error('db down');
        state.publication = { ...state.publication, ...done, status: 'published', completedAt: new Date(NOW).toISOString() };
        return state.publication;
      },
      fail: async (_held, failure) => {
        state.publication = { ...state.publication, status: 'failed', lastErrorCode: failure.code, lastErrorMessage: failure.message, lockToken: null };
      },
      retryLater: async (_held, failure) => {
        state.publication = {
          ...state.publication,
          status: 'pending',
          nextRetryAt: failure.nextRetryAt.toISOString(),
          lastErrorCode: failure.code,
          lastErrorMessage: failure.message,
          lockToken: null,
        };
      },
      recordAttempt: async (record) => {
        state.attempts.push(record);
      },
      stillPublishable: async () => options.still ?? true,
    },
    signImageUrl: async () => 'https://storage.example/a.jpg?token=SIGNED-URL-TOKEN',
    log: (event, entry) => logs.push(`${event} ${JSON.stringify(entry)}`),
    now: () => new Date(NOW),
  };
  return { deps, state, logs };
}

const plan = () => checkPublishable({ content, creative, account: account(), existing: null, now: NOW });

describe('runPublication', () => {
  it('records media and permalink and logs without secrets', async () => {
    const publish = vi.fn<PublishingAdapter['publish']>(async (input, publishHooks) => {
      expect(input.token.reveal()).toBe(TOKEN_VALUE);
      await publishHooks.onContainer('900');
      await publishHooks.beforePublish();
      return { containerId: '900', mediaId: '555', permalink: 'https://www.instagram.com/p/X/', recovered: false };
    });
    const { deps, state, logs } = memoryDeps({ publish });
    const result = await runPublication({ publication: state.publication, plan: plan(), creativeOrigin: { provider: 'openai', model: 'gpt-image-2.5-flare' } }, deps);
    expect(result.status).toBe('published');
    expect(state.publication).toMatchObject({ status: 'published', containerId: '900', mediaId: '555', permalink: 'https://www.instagram.com/p/X/', accountName: 'hineni.teste' });
    const joined = logs.join('\n');
    expect(joined).toContain('"status":"published"');
    expect(joined).toContain('"creativeModel":"gpt-image-2.5-flare"');
    expect(joined).toContain('"permalink":"https://www.instagram.com/p/X/"');
    expect(joined).not.toContain(TOKEN_VALUE);
    expect(joined).not.toContain('SIGNED-URL-TOKEN');
    // History: one manual attempt, published.
    expect(state.attempts).toHaveLength(1);
    expect(state.attempts[0]).toMatchObject({ attempt: 1, trigger: 'manual', result: 'published', errorCode: null, nextRetryAt: null });
    expect(JSON.stringify(state.attempts)).not.toContain(TOKEN_VALUE);
    expect(JSON.stringify(state.attempts)).not.toContain('SIGNED-URL-TOKEN');
  });

  it('schedules a retry for a transient failure when the scheduler asks, and fails a permanent one at once', async () => {
    const retryAt = new Date(NOW + 120_000);
    const retry = vi.fn(() => retryAt);
    const transient = memoryDeps({ publish: async () => Promise.reject(new PublishingError('meta_error', { retryable: true, detail: { code: 2, status: 500, traceId: 'Abc_1' } })) });
    const result = await runPublication(
      { publication: transient.state.publication, plan: plan(), creativeOrigin: { provider: null, model: null }, trigger: 'scheduled', retry },
      transient.deps,
    );
    expect(result).toEqual({ status: 'retry_scheduled', code: 'meta_error', nextRetryAt: retryAt });
    expect(retry).toHaveBeenCalledWith({ attempts: 1, code: 'meta_error', retryable: true });
    expect(transient.state.publication).toMatchObject({ status: 'pending', nextRetryAt: retryAt.toISOString(), lastErrorCode: 'meta_error' });
    expect(transient.state.attempts[0]).toMatchObject({ trigger: 'scheduled', result: 'retry_scheduled', errorCode: 'meta_error', platform: { code: 2, status: 500, traceId: 'Abc_1' } });

    // The policy says no more attempts: failed.
    const last = memoryDeps({ publish: async () => Promise.reject(new PublishingError('timeout', { retryable: true })) });
    expect(
      await runPublication({ publication: last.state.publication, plan: plan(), creativeOrigin: { provider: null, model: null }, trigger: 'retry', retry: () => null }, last.deps),
    ).toEqual({ status: 'failed', code: 'timeout' });
    expect(last.state.publication.status).toBe('failed');

    // Without a policy ("Publicar agora") a transient failure is final too.
    const manual = memoryDeps({ publish: async () => Promise.reject(new PublishingError('meta_error', { retryable: true })) });
    expect((await runPublication({ publication: manual.state.publication, plan: plan(), creativeOrigin: { provider: null, model: null } }, manual.deps)).status).toBe('failed');
  });

  it('records a failure and flags the account when the token is no longer valid', async () => {
    const { deps, state, logs } = memoryDeps({ publish: async () => Promise.reject(new PublishingError('token_expired', { detail: { code: 190 } })) });
    const result = await runPublication({ publication: state.publication, plan: plan(), creativeOrigin: { provider: null, model: null } }, deps);
    expect(result).toEqual({ status: 'failed', code: 'token_expired' });
    expect(state.publication).toMatchObject({ status: 'failed', lastErrorCode: 'token_expired', lastErrorMessage: publishingErrorMessage('token_expired') });
    expect(state.account).toMatchObject({ status: 'needs_reauth', lastErrorCode: 'token_expired' });
    expect(logs.join('\n')).toContain('"platformCode":190');
  });

  it('does not publish when the content changed meanwhile', async () => {
    const final = vi.fn();
    const { deps, state } = memoryDeps(
      {
        publish: async (_input, publishHooks) => {
          await publishHooks.beforePublish();
          final();
          return { containerId: '1', mediaId: '2', permalink: null, recovered: false };
        },
      },
      { still: false },
    );
    const result = await runPublication({ publication: state.publication, plan: plan(), creativeOrigin: { provider: null, model: null } }, deps);
    expect(result).toEqual({ status: 'failed', code: 'content_changed' });
    expect(final).not.toHaveBeenCalled();
  });

  it('leaves an uncertain attempt "publishing" (never failed: a retry could publish twice)', async () => {
    const { deps, state } = memoryDeps({ publish: async () => Promise.reject(new PublishingError('timeout', { uncertain: true })) });
    const result = await runPublication({ publication: state.publication, plan: plan(), creativeOrigin: { provider: null, model: null } }, deps);
    expect(result.status).toBe('uncertain');
    expect(state.publication.status).toBe('publishing');

    const saving = memoryDeps({ publish: async () => ({ containerId: '1', mediaId: '2', permalink: null, recovered: false }) }, { completeFails: true });
    expect((await runPublication({ publication: saving.state.publication, plan: plan(), creativeOrigin: { provider: null, model: null } }, saving.deps)).status).toBe(
      'uncertain',
    );
    expect(saving.state.publication.status).toBe('publishing');
  });

  it('fails cleanly without a stored token', async () => {
    const { deps, state } = memoryDeps({ publish: vi.fn() });
    state.token = null;
    expect(await runPublication({ publication: state.publication, plan: plan(), creativeOrigin: { provider: null, model: null } }, deps)).toEqual({
      status: 'failed',
      code: 'account_disconnected',
    });
  });
});

describe('accounts', () => {
  it('connects: stores the account and only an encrypted token', async () => {
    const exchangeCode = vi.fn<PublishingAdapter['exchangeCode']>(async () => ({
      token: new SecretToken(TOKEN_VALUE),
      issuedAt: new Date(NOW),
      expiresAt: new Date(NOW + 60 * 86_400_000),
      profile: { externalAccountId: IG_ID, accountName: 'hineni.teste', accountType: 'BUSINESS' },
      permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
    }));
    const { deps, state, logs } = memoryDeps({ exchangeCode });
    state.token = null;
    const saved = await connectAccount({ code: 'code-1234567890', redirectUri: 'https://app/cb', organizationId: ORG, userId: 'u1' }, deps);
    expect(saved.accountName).toBe('hineni.teste');
    expect(JSON.stringify(state.token)).not.toContain(TOKEN_VALUE);
    expect(decryptToken(state.token!, owner, keys).reveal()).toBe(TOKEN_VALUE);
    expect(logs.join('\n')).not.toContain(TOKEN_VALUE);
  });

  it('verifies, refreshing only a token at least 24 h old', async () => {
    const refresh = vi.fn<PublishingAdapter['refresh']>(async () => ({ token: new SecretToken('new-token'), issuedAt: new Date(NOW), expiresAt: new Date(NOW + 60 * 86_400_000) }));
    const verify = vi.fn<PublishingAdapter['verify']>(async () => ({ externalAccountId: '17841400000000001', accountName: 'hineni.teste', accountType: 'BUSINESS' }));

    const old = memoryDeps({ refresh, verify });
    const result = await verifyAccount(old.state.account, old.deps);
    expect(result).toMatchObject({ ok: true, refreshed: true });
    expect(old.state.savedTokens).toBe(1);
    expect(old.state.account).toMatchObject({ tokenRefreshedAt: new Date(NOW).toISOString(), tokenRefreshFailures: 0 });

    refresh.mockClear();
    const fresh = memoryDeps({ refresh, verify }, { tokenIssuedAt: new Date(NOW - 3_600_000).toISOString() });
    expect(await verifyAccount(fresh.state.account, fresh.deps)).toMatchObject({ ok: true, refreshed: false });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('asks for a new connection when the token stopped working', async () => {
    const { deps, state } = memoryDeps({ verify: async () => Promise.reject(new PublishingError('token_expired')) });
    expect(await verifyAccount(state.account, deps)).toMatchObject({ ok: false, code: 'token_expired' });
    expect(state.account.status).toBe('needs_reauth');

    const other = memoryDeps({ verify: async () => ({ externalAccountId: '999', accountName: 'other', accountType: 'BUSINESS' }) });
    expect(await verifyAccount(other.state.account, other.deps)).toMatchObject({ ok: false, code: 'token_expired' });
  });
});

describe('runPublication: story sequence', () => {
  const storyPlan = () =>
    checkPublishable({
      content: { ...content, format: 'story', caption: null },
      creative: {
        ...creative,
        preset: 'story',
        width: 1008,
        height: 1792,
        brief: { frames: [{ headline: 'a' }, { headline: 'b' }, { headline: 'c' }] },
      },
      account: account(),
      existing: null,
      now: NOW,
    });

  it('plans the 3 frame paths in order for a story sequence, 1 otherwise', () => {
    expect(storyPlan().framePaths).toEqual([
      `${ORG}/${content.id}/v1-x.jpg`,
      `${ORG}/${content.id}/v1-x-f2.jpg`,
      `${ORG}/${content.id}/v1-x-f3.jpg`,
    ]);
    expect(plan().framePaths).toEqual([creative.storagePath]);
  });

  it('publishes the screens in order, saving progress after each frame', async () => {
    const published: string[] = [];
    let counter = 0;
    const { deps, state } = memoryDeps({
      publish: async (input, publishHooks) => {
        counter++;
        await publishHooks.onContainer(`c${counter}`);
        await publishHooks.beforePublish();
        published.push(input.imageUrl);
        return { containerId: `c${counter}`, mediaId: `m${counter}`, permalink: `https://www.instagram.com/stories/x/${counter}/`, recovered: false };
      },
    });
    deps.signImageUrl = async (path) => `https://storage.example/${path}`;
    const sleep = vi.fn(async () => undefined);
    deps.sleep = sleep;
    state.publication = publication({ format: 'story_image' });

    const result = await runPublication({ publication: state.publication, plan: storyPlan(), creativeOrigin: { provider: null, model: null } }, deps);

    expect(result.status).toBe('published');
    expect(published).toEqual([
      `https://storage.example/${ORG}/${content.id}/v1-x.jpg`,
      `https://storage.example/${ORG}/${content.id}/v1-x-f2.jpg`,
      `https://storage.example/${ORG}/${content.id}/v1-x-f3.jpg`,
    ]);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(state.publication).toMatchObject({
      status: 'published',
      mediaId: 'm1',
      frameMediaIds: ['m1', 'm2', 'm3'],
      permalink: 'https://www.instagram.com/stories/x/1/',
    });
  });

  it('resumes after a failure without republishing screens already out', async () => {
    let failSecond = true;
    const published: string[] = [];
    let counter = 0;
    const { deps, state } = memoryDeps({
      publish: async (input, publishHooks) => {
        counter++;
        await publishHooks.onContainer(`c${counter}`);
        await publishHooks.beforePublish();
        if (failSecond && input.imageUrl.includes('-f2')) throw new PublishingError('meta_error', { retryable: true });
        published.push(input.imageUrl);
        return { containerId: `c${counter}`, mediaId: `m${counter}`, permalink: null, recovered: false };
      },
    });
    deps.signImageUrl = async (path) => `https://storage.example/${path}`;
    deps.sleep = async () => undefined;
    state.publication = publication({ format: 'story_image' });
    const retry = () => new Date(NOW + 120_000);

    const first = await runPublication(
      { publication: state.publication, plan: storyPlan(), creativeOrigin: { provider: null, model: null }, trigger: 'scheduled', retry },
      deps,
    );
    expect(first.status).toBe('retry_scheduled');
    // Screen 1 went out and its progress was saved before screen 2 failed.
    expect(state.publication.frameMediaIds).toEqual(['m1']);
    expect(published).toHaveLength(1);

    failSecond = false;
    state.publication = { ...state.publication, status: 'publishing', containerId: null };
    const second = await runPublication(
      { publication: state.publication, plan: storyPlan(), creativeOrigin: { provider: null, model: null }, trigger: 'retry', retry },
      deps,
    );
    expect(second.status).toBe('published');
    // Only screens 2 and 3 were published in the retry, in order.
    expect(published.map((url) => url.split('/').pop())).toEqual(['v1-x.jpg', 'v1-x-f2.jpg', 'v1-x-f3.jpg']);
    expect(state.publication.frameMediaIds).toHaveLength(3);
    expect(state.publication.mediaId).toBe('m1');
  });
});
