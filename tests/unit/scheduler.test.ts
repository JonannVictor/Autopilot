// Scheduler (Etapa 3), no network and no database: retry policy and error
// classification, time zones (the organization's, never the server's),
// scheduling rules, token renewal, the worker against an in-memory store
// (scheduled → published, transient → retry, permanent → failed, not ready →
// failed without calling the platform, stale manual attempt recovered once),
// two workers over the same claim, the internal endpoint's secret check and
// the derived calendar/token states.

import { describe, expect, it, vi } from 'vitest';
import { calendarStatus } from '@/lib/calendar/view';
import type { ContentItem } from '@/lib/content/types';
import { creativeFingerprint } from '@/lib/creative/planner';
import type { Creative } from '@/lib/creative/types';
import { deriveKeys, encryptToken } from '@/lib/publishing/crypto';
import { PublishingError, publishingErrorMessage } from '@/lib/publishing/errors';
import type { AttemptRecord } from '@/lib/publishing/repository';
import type { PublishingDeps } from '@/lib/publishing/service';
import { SecretToken, type Publication, type PublishingAdapter, type SocialAccount } from '@/lib/publishing/types';
import { publicationFormatFor, publicationView, tokenStateOf } from '@/lib/publishing/validation';
import { interval } from '@/lib/scheduler/lock';
import { isTransientFailure, MAX_ATTEMPTS, nextRetryAt, retryDecision, RETRY_DELAYS_MS } from '@/lib/scheduler/retry';
import { isAuthorizedSchedulerRequest } from '@/lib/scheduler/server';
import { renewTokens, shouldGiveUpRenewal, type RenewalDeps } from '@/lib/scheduler/token-renewal';
import { SCHEDULER_POLICY, triggerFor, type ClaimedPublication } from '@/lib/scheduler/types';
import {
  checkScheduleTime,
  defaultScheduleLocal,
  formatScheduleTime,
  isValidTimeZone,
  resolveTimeZone,
  scheduleRequestSchema,
  utcToZonedLocal,
  zonedLocalToUtc,
} from '@/lib/scheduler/validation';
import { processClaimed, runSchedulerTick, type SchedulerDeps } from '@/lib/scheduler/worker';

const ORG = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const CONTENT_ID = '77777777-7777-4777-8777-777777777777';
const CREATIVE_ID = '88888888-8888-4888-8888-888888888888';
const NOW = Date.parse('2026-10-05T12:00:00.000Z');
const keys = deriveKeys(Buffer.alloc(32, 7).toString('base64'))!;
const TOKEN_VALUE = 'IGQVJ-scheduler-secret-token';

// -----------------------------------------------------------------------------
// Retry policy
// -----------------------------------------------------------------------------

describe('retry policy', () => {
  const now = new Date(NOW);
  it('backs off 2 → 10 → 30 minutes and stops after the 4th attempt', () => {
    const middle = () => 0.5; // no jitter
    expect(MAX_ATTEMPTS).toBe(4);
    expect(nextRetryAt(1, now, middle)?.getTime()).toBe(NOW + RETRY_DELAYS_MS[0]);
    expect(nextRetryAt(2, now, middle)?.getTime()).toBe(NOW + 10 * 60_000);
    expect(nextRetryAt(3, now, middle)?.getTime()).toBe(NOW + 30 * 60_000);
    expect(nextRetryAt(4, now, middle)).toBeNull();
    expect(nextRetryAt(0, now, middle)).toBeNull();
    expect(nextRetryAt(1.5, now, middle)).toBeNull();
  });

  it('keeps the jitter within ±20 %', () => {
    expect(nextRetryAt(1, now, () => 0)?.getTime()).toBe(NOW + 0.8 * 120_000);
    expect(nextRetryAt(1, now, () => 0.999999)!.getTime()).toBeLessThanOrEqual(NOW + 1.2 * 120_000);
    expect(nextRetryAt(1, now, () => 0.999999)!.getTime()).toBeGreaterThan(NOW + 1.19 * 120_000);
  });

  it('retries only transient failures that the adapter also marked retryable', () => {
    for (const code of ['timeout', 'meta_error', 'media_unreachable', 'rate_limited', 'unexpected'] as const) expect(isTransientFailure(code, true)).toBe(true);
    // The adapter said no (e.g. the 24 h publishing limit is rate_limited but not retryable).
    expect(isTransientFailure('rate_limited', false)).toBe(false);
    expect(isTransientFailure('meta_error', false)).toBe(false);
    for (const code of [
      'token_expired',
      'missing_permission',
      'account_restricted',
      'account_not_eligible',
      'invalid_creative',
      'invalid_caption',
      'content_not_approved',
      'creative_not_approved',
      'creative_outdated',
      'content_changed',
      'unsupported_format',
      'account_disconnected',
    ] as const) {
      expect(isTransientFailure(code, true)).toBe(false);
    }
    expect(retryDecision({ attempts: 1, code: 'timeout', retryable: true, now, random: () => 0.5 })).toEqual(new Date(NOW + 120_000));
    expect(retryDecision({ attempts: 1, code: 'token_expired', retryable: true, now })).toBeNull();
    expect(retryDecision({ attempts: MAX_ATTEMPTS, code: 'timeout', retryable: true, now })).toBeNull();
  });

  it('names where an attempt came from', () => {
    expect(triggerFor('scheduled')).toBe('scheduled');
    expect(triggerFor('pending')).toBe('retry');
    expect(triggerFor('publishing')).toBe('recovery');
  });

  it('writes Postgres intervals in milliseconds', () => {
    expect(interval(SCHEDULER_POLICY.staleAfterMs)).toBe('600000 milliseconds');
    expect(interval(-5)).toBe('0 milliseconds');
  });
});

// -----------------------------------------------------------------------------
// Time zones and scheduling rules
// -----------------------------------------------------------------------------

describe('time zones', () => {
  it('knows valid IANA zones and falls back to Brasília', () => {
    expect(isValidTimeZone('America/Sao_Paulo')).toBe(true);
    expect(isValidTimeZone('Europe/Lisbon')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('America/Sao_Paulo; drop table')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(resolveTimeZone(null)).toBe('America/Sao_Paulo');
    expect(resolveTimeZone('Nowhere/City')).toBe('America/Sao_Paulo');
  });

  it('turns a wall-clock time of the organization into the instant (never the server zone)', () => {
    expect(zonedLocalToUtc('2026-10-05T10:00', 'America/Sao_Paulo')?.toISOString()).toBe('2026-10-05T13:00:00.000Z');
    expect(zonedLocalToUtc('2026-10-05T10:00', 'Europe/Lisbon')?.toISOString()).toBe('2026-10-05T09:00:00.000Z');
    expect(zonedLocalToUtc('2026-10-05T10:00', 'Asia/Tokyo')?.toISOString()).toBe('2026-10-05T01:00:00.000Z');
    expect(zonedLocalToUtc('2026-10-05T10:00', 'UTC')?.toISOString()).toBe('2026-10-05T10:00:00.000Z');
    // Round trip.
    expect(utcToZonedLocal('2026-10-05T13:00:00.000Z', 'America/Sao_Paulo')).toBe('2026-10-05T10:00');
    expect(utcToZonedLocal(new Date('2026-12-31T23:30:00.000Z'), 'Asia/Tokyo')).toBe('2027-01-01T08:30');
  });

  it('handles daylight-saving gaps and overlaps', () => {
    // New York, 2026-03-08: 02:00 → 03:00 (02:30 does not exist): moves forward by the jump.
    expect(zonedLocalToUtc('2026-03-08T02:30', 'America/New_York')?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
    expect(zonedLocalToUtc('2026-03-08T03:30', 'America/New_York')?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
    // 2026-11-01: 02:00 → 01:00 (01:30 happens twice): the first one (EDT).
    expect(zonedLocalToUtc('2026-11-01T01:30', 'America/New_York')?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(zonedLocalToUtc('2026-11-01T03:00', 'America/New_York')?.toISOString()).toBe('2026-11-01T08:00:00.000Z');
  });

  it('rejects malformed local times', () => {
    for (const bad of ['2026-02-30T10:00', '2026-13-01T10:00', '2026-10-05T24:00', '2026-10-05 10:00', '2026-10-05T10:00:00Z', '']) {
      expect(zonedLocalToUtc(bad, 'America/Sao_Paulo')).toBeNull();
    }
  });

  it('formats times in the organization zone', () => {
    expect(formatScheduleTime('2026-10-05T13:00:00.000Z', 'America/Sao_Paulo')).toMatch(/05\/10 às 10:00$/);
    expect(formatScheduleTime('2026-10-05T13:00:00.000Z', 'Asia/Tokyo')).toMatch(/05\/10 às 22:00$/);
  });
});

describe('scheduling rules', () => {
  const now = new Date(NOW); // 09:00 in São Paulo
  it('accepts 5 minutes to 90 days ahead, in the organization zone', () => {
    expect(checkScheduleTime('2026-10-05T09:06', 'America/Sao_Paulo', now)).toEqual({ at: new Date('2026-10-05T12:06:00.000Z') });
    expect(checkScheduleTime('2026-10-05T09:04', 'America/Sao_Paulo', now)).toEqual({ problem: 'too_soon' });
    expect(checkScheduleTime('2026-10-05T08:00', 'America/Sao_Paulo', now)).toEqual({ problem: 'too_soon' });
    expect(checkScheduleTime('2027-01-10T10:00', 'America/Sao_Paulo', now)).toEqual({ problem: 'too_far' });
    expect(checkScheduleTime('2026-10-05T25:00', 'America/Sao_Paulo', now)).toEqual({ problem: 'invalid' });
    // Same wall-clock text, another zone: another instant.
    expect(checkScheduleTime('2026-10-05T09:06', 'Asia/Tokyo', now)).toEqual({ problem: 'too_soon' });
  });

  it('starts the field on the planned day at 10:00, or the next whole hour', () => {
    expect(defaultScheduleLocal('2026-10-07', 'America/Sao_Paulo', now)).toBe('2026-10-07T10:00');
    expect(defaultScheduleLocal('2026-10-05', 'America/Sao_Paulo', now)).toBe('2026-10-05T10:00');
    expect(defaultScheduleLocal('2026-10-01', 'America/Sao_Paulo', now)).toBe('2026-10-05T10:00');
    expect(defaultScheduleLocal(null, 'America/Sao_Paulo', new Date('2026-10-05T12:58:00.000Z'))).toBe('2026-10-05T11:00');
  });

  it('validates the "Agendar" body', () => {
    expect(scheduleRequestSchema.safeParse({ contentId: CONTENT_ID, scheduledFor: '2026-10-05T10:00' }).success).toBe(true);
    expect(scheduleRequestSchema.safeParse({ contentId: 'x', scheduledFor: '2026-10-05T10:00' }).success).toBe(false);
    expect(scheduleRequestSchema.safeParse({ contentId: CONTENT_ID, scheduledFor: '2026-10-05T13:00:00Z' }).success).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Fixtures: an in-memory store behind the real Publishing Engine
// -----------------------------------------------------------------------------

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
    connectedAt: '2026-09-01T10:00:00.000Z',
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

function publication(overrides: Partial<Publication> = {}): Publication {
  return {
    id: '66666666-6666-4666-8666-666666666666',
    organizationId: ORG,
    contentId: CONTENT_ID,
    creativeId: CREATIVE_ID,
    socialAccountId: ACCOUNT_ID,
    platform: 'instagram',
    format: 'feed_image',
    status: 'publishing',
    scheduledFor: new Date(NOW - 30_000).toISOString(),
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
    lockToken: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    requestedBy: null,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

function item(overrides: Partial<ContentItem> = {}): ContentItem {
  return {
    id: CONTENT_ID,
    strategyId: null,
    format: 'post',
    pillar: null,
    topic: null,
    objective: null,
    serviceId: null,
    concept: null,
    title: 'Título aprovado',
    caption: 'Legenda aprovada.',
    script: null,
    cta: null,
    visualBrief: null,
    status: 'approved',
    plannedDate: '2026-10-05',
    generation: null,
    approvedBy: null,
    approvedAt: null,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

function creative(content: ContentItem, overrides: Partial<Creative> = {}): Creative {
  return {
    id: CREATIVE_ID,
    organizationId: ORG,
    contentId: content.id,
    version: 1,
    status: 'approved',
    isCurrent: true,
    preset: 'feed_portrait',
    width: 1024,
    height: 1280,
    mimeType: 'image/jpeg',
    storagePath: `${ORG}/${content.id}/v1.jpg`,
    baseStoragePath: null,
    byteSize: 400_000,
    provider: 'openai',
    model: 'gpt-image-2.5-flare',
    quality: 'medium',
    brief: null,
    briefVersion: 1,
    costUsd: 0.01,
    durationMs: 1000,
    errorCode: null,
    fallbacks: [],
    sourceFingerprint: creativeFingerprint(content),
    approvedBy: null,
    approvedAt: null,
    createdBy: null,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    completedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}

type World = {
  publications: Map<string, Publication>;
  item: ContentItem | null;
  creatives: Creative[];
  account: SocialAccount;
  attempts: AttemptRecord[];
  logs: string[];
  publishCalls: number;
  savedTokens: number;
  renewalFailures: { failures: number; giveUp: boolean }[];
};

/** The real Publishing Engine and worker over an in-memory store; the platform is a fake adapter. */
function world(fakeAdapter: Partial<PublishingAdapter>, setup: Partial<World> = {}) {
  const content = setup.item === undefined ? item() : setup.item;
  const state: World = {
    publications: new Map(),
    item: content,
    creatives: setup.creatives ?? (content ? [creative(content)] : []),
    account: setup.account ?? account(),
    attempts: [],
    logs: [],
    publishCalls: 0,
    savedTokens: 0,
    renewalFailures: [],
  };
  const owner = { socialAccountId: ACCOUNT_ID, organizationId: ORG };
  let stored = encryptToken(new SecretToken(TOKEN_VALUE), owner, keys);
  const held = (id: string, lockToken: string | null) => {
    const row = state.publications.get(id);
    return row && row.status === 'publishing' && row.lockToken === lockToken ? row : null;
  };
  const write = (id: string, changes: Partial<Publication>) => {
    const row = state.publications.get(id)!;
    const next = { ...row, ...changes };
    state.publications.set(id, next);
    return next;
  };

  const publishing: PublishingDeps = {
    adapter: {
      platform: 'instagram',
      supports: publicationFormatFor,
      ...fakeAdapter,
      publish: async (input, hooks) => {
        state.publishCalls++;
        return fakeAdapter.publish!(input, hooks);
      },
    } as PublishingAdapter,
    keys,
    store: {
      loadToken: async () => ({ ...stored, issuedAt: new Date(NOW - 50 * 86_400_000).toISOString(), expiresAt: state.account.expiresAt }),
      saveToken: async (tokenOwner, grant) => {
        stored = encryptToken(grant.token, tokenOwner, keys);
        state.savedTokens++;
      },
      saveAccount: async () => state.account,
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
      saveContainer: async (p, containerId) => {
        if (!held(p.id, p.lockToken)) throw new PublishingError('content_changed');
        write(p.id, { containerId });
      },
      saveFrameProgress: async (p, progress) => {
        if (!held(p.id, p.lockToken)) throw new PublishingError('content_changed');
        write(p.id, { frameMediaIds: progress.frameMediaIds, permalink: progress.permalink, containerId: null });
      },
      complete: async (p, done) => {
        if (!held(p.id, p.lockToken)) throw new Error('not held');
        return write(p.id, { ...done, status: 'published', completedAt: new Date(NOW).toISOString(), lockToken: null, lockedAt: null });
      },
      fail: async (p, failure) => {
        if (!held(p.id, p.lockToken)) return;
        write(p.id, { status: 'failed', lastErrorCode: failure.code, lastErrorMessage: failure.message, lockToken: null, lockedAt: null });
      },
      retryLater: async (p, failure) => {
        if (!held(p.id, p.lockToken)) return;
        write(p.id, { status: 'pending', nextRetryAt: failure.nextRetryAt.toISOString(), lastErrorCode: failure.code, lastErrorMessage: failure.message, lockToken: null, lockedAt: null });
      },
      recordAttempt: async (record) => {
        state.attempts.push(record);
      },
      stillPublishable: async () => true,
    },
    signImageUrl: async () => 'https://storage.example/a.jpg?token=SIGNED-URL-TOKEN',
    log: (event, entry) => state.logs.push(`${event} ${JSON.stringify(entry)}`),
    now: () => new Date(NOW),
  };

  let lockCounter = 0;
  /** Same rules as claim_due_publications(): due rows, each taken once, new lock token. */
  const claimDue = async (): Promise<ClaimedPublication[]> => {
    const claimed: ClaimedPublication[] = [];
    for (const row of state.publications.values()) {
      const due =
        (row.status === 'scheduled' && Date.parse(row.scheduledFor!) <= NOW) ||
        (row.status === 'pending' && Date.parse(row.nextRetryAt!) <= NOW) ||
        (row.status === 'publishing' && Date.parse(row.lockedAt!) < NOW - SCHEDULER_POLICY.staleAfterMs);
      if (!due) continue;
      const claimedFrom = row.status as ClaimedPublication['claimedFrom'];
      const taken = write(row.id, {
        status: 'publishing',
        attempts: row.attempts + 1,
        lockToken: `lock-${++lockCounter}`,
        lockedAt: new Date(NOW).toISOString(),
        startedAt: new Date(NOW).toISOString(),
        nextRetryAt: null,
      });
      claimed.push({ publication: taken, claimedFrom });
    }
    return claimed;
  };

  const deps: SchedulerDeps = {
    publishing,
    claimDue,
    loadInputs: async () => ({ item: state.item, creatives: state.creatives, account: state.account }),
    claimRenewals: async () => [],
    expireAccounts: async () => 0,
    recordRenewalFailure: async (_account, failure) => {
      state.renewalFailures.push(failure);
    },
    log: (event, entry) => state.logs.push(`${event} ${JSON.stringify(entry)}`),
    now: () => new Date(NOW),
    random: () => 0.5,
  };
  return { state, deps };
}

const ok: PublishingAdapter['publish'] = async (_input, hooks) => {
  await hooks.onContainer('900');
  await hooks.beforePublish();
  return { containerId: '900', mediaId: '555', permalink: 'https://www.instagram.com/p/X/', recovered: false };
};

function scheduled(overrides: Partial<Publication> = {}): Publication {
  return publication({ status: 'scheduled', attempts: 0, lockToken: null, lockedAt: null, startedAt: null, ...overrides });
}

// -----------------------------------------------------------------------------
// Worker
// -----------------------------------------------------------------------------

describe('worker', () => {
  it('publishes a due scheduled publication through the Publishing Engine and records the attempt', async () => {
    const { state, deps } = world({ publish: ok });
    state.publications.set('p1', scheduled({ id: 'p1' }));
    const summary = await runSchedulerTick(deps);
    expect(summary).toMatchObject({ claimed: 1, published: 1, failed: 0, retryScheduled: 0 });
    expect(state.publications.get('p1')).toMatchObject({ status: 'published', mediaId: '555', permalink: 'https://www.instagram.com/p/X/', attempts: 1 });
    expect(state.attempts).toEqual([expect.objectContaining({ attempt: 1, trigger: 'scheduled', result: 'published' })]);
    const logs = state.logs.join('\n');
    expect(logs).toContain('"trigger":"scheduled"');
    expect(logs).toContain('tick {"claimed":1,"published":1');
    expect(logs).not.toContain(TOKEN_VALUE);
    expect(logs).not.toContain('SIGNED-URL-TOKEN');
  });

  it('leaves future schedules alone', async () => {
    const { state, deps } = world({ publish: ok });
    state.publications.set('p1', scheduled({ id: 'p1', scheduledFor: new Date(NOW + 60_000).toISOString() }));
    expect((await runSchedulerTick(deps)).claimed).toBe(0);
    expect(state.publications.get('p1')!.status).toBe('scheduled');
    expect(state.publishCalls).toBe(0);
  });

  it('retries a transient failure with backoff until it goes out', async () => {
    let calls = 0;
    const flaky: PublishingAdapter['publish'] = async (input, hooks) => {
      calls++;
      if (calls === 1) throw new PublishingError('meta_error', { retryable: true, detail: { status: 500, code: 2 } });
      return ok(input, hooks);
    };
    const { state, deps } = world({ publish: flaky });
    state.publications.set('p1', scheduled({ id: 'p1' }));

    expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, retryScheduled: 1 });
    const waiting = state.publications.get('p1')!;
    expect(waiting).toMatchObject({ status: 'pending', lastErrorCode: 'meta_error', nextRetryAt: new Date(NOW + 120_000).toISOString(), attempts: 1 });
    expect(publicationView(waiting, NOW)).toMatchObject({ status: 'pending', stage: 'waiting', maxAttempts: MAX_ATTEMPTS, errorCode: 'meta_error' });

    // Not due yet: nothing happens.
    expect((await runSchedulerTick(deps)).claimed).toBe(0);
    // Its time came.
    state.publications.set('p1', { ...waiting, nextRetryAt: new Date(NOW - 1).toISOString() });
    expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, published: 1 });
    expect(state.publications.get('p1')).toMatchObject({ status: 'published', attempts: 2 });
    expect(state.attempts.map((attempt) => [attempt.trigger, attempt.result, attempt.attempt])).toEqual([
      ['scheduled', 'retry_scheduled', 1],
      ['retry', 'published', 2],
    ]);
  });

  it('never retries forever: the 4th failed attempt is final', async () => {
    const { state, deps } = world({ publish: async () => Promise.reject(new PublishingError('timeout', { retryable: true })) });
    state.publications.set('p1', scheduled({ id: 'p1' }));
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await runSchedulerTick(deps);
      const row = state.publications.get('p1')!;
      if (row.status === 'pending') state.publications.set('p1', { ...row, nextRetryAt: new Date(NOW - 1).toISOString() });
    }
    expect(state.publications.get('p1')).toMatchObject({ status: 'failed', lastErrorCode: 'timeout', attempts: MAX_ATTEMPTS });
    expect(state.publishCalls).toBe(MAX_ATTEMPTS);
    expect((await runSchedulerTick(deps)).claimed).toBe(0);
  });

  it('fails a permanent error at once and flags the account', async () => {
    const { state, deps } = world({ publish: async () => Promise.reject(new PublishingError('token_expired', { detail: { code: 190 } })) });
    state.publications.set('p1', scheduled({ id: 'p1' }));
    expect(await runSchedulerTick(deps)).toMatchObject({ failed: 1, retryScheduled: 0 });
    expect(state.publications.get('p1')).toMatchObject({ status: 'failed', lastErrorCode: 'token_expired', lastErrorMessage: publishingErrorMessage('token_expired') });
    expect(state.account.status).toBe('needs_reauth');
    expect(state.attempts[0]).toMatchObject({ result: 'failed', errorCode: 'token_expired', platform: { code: 190 } });
  });

  it('does not call the platform when the content is no longer ready', async () => {
    const cases: [Partial<World>, string][] = [
      [{ item: item({ status: 'draft' }) }, 'content_not_approved'],
      [{ item: null }, 'not_found'],
      [{ creatives: [creative(item(), { status: 'ready' })] }, 'creative_not_approved'],
      [{ creatives: [creative(item(), { sourceFingerprint: 'stale' })] }, 'creative_outdated'],
      [{ account: account({ status: 'needs_reauth', lastErrorCode: 'token_expired' }) }, 'token_expired'],
      [{ creatives: [creative(item(), { id: '99999999-9999-4999-8999-999999999999' })] }, 'content_changed'],
    ];
    for (const [setup, code] of cases) {
      const publish = vi.fn(ok);
      const { state, deps } = world({ publish }, setup);
      state.publications.set('p1', scheduled({ id: 'p1' }));
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, notReady: 1 });
      expect(state.publications.get('p1')).toMatchObject({ status: 'failed', lastErrorCode: code });
      expect(state.publishCalls).toBe(0);
      expect(state.attempts[0]).toMatchObject({ result: 'failed', errorCode: code });
    }
  });

  it('recovers a stale "Publicar agora" attempt once, from its saved container, without the retry policy', async () => {
    const resumed = vi.fn<PublishingAdapter['publish']>(async (input) => {
      expect(input.existingContainerId).toBe('900');
      return { containerId: '900', mediaId: '555', permalink: null, recovered: true };
    });
    const { state, deps } = world({ publish: resumed });
    state.publications.set(
      'p1',
      publication({ id: 'p1', scheduledFor: null, containerId: '900', lockedAt: new Date(NOW - 11 * 60_000).toISOString(), lockToken: 'old-lock' }),
    );
    expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, published: 1 });
    expect(state.attempts[0]).toMatchObject({ trigger: 'recovery', attempt: 2, result: 'published' });

    // A transient failure of a manual attempt is final (no automatic retry).
    const failing = world({ publish: async () => Promise.reject(new PublishingError('meta_error', { retryable: true })) });
    failing.state.publications.set('p1', publication({ id: 'p1', scheduledFor: null, lockedAt: new Date(NOW - 11 * 60_000).toISOString() }));
    expect(await runSchedulerTick(failing.deps)).toMatchObject({ failed: 1, retryScheduled: 0 });
  });

  it('two workers over the same due publication: only one publishes', async () => {
    const { state, deps } = world({ publish: ok });
    state.publications.set('p1', scheduled({ id: 'p1' }));
    // The claim is atomic: run both ticks "at the same instant".
    const [a, b] = await Promise.all([runSchedulerTick(deps), runSchedulerTick(deps)]);
    expect(a.claimed + b.claimed).toBe(1);
    expect(a.published + b.published).toBe(1);
    expect(state.publishCalls).toBe(1);
  });

  it('a taken-over attempt can no longer record anything', async () => {
    const { state, deps } = world({ publish: ok });
    const claimed: ClaimedPublication = { publication: publication({ id: 'p1', lockToken: 'old' }), claimedFrom: 'scheduled' };
    // Meanwhile another worker took it over (new lock token).
    state.publications.set('p1', publication({ id: 'p1', lockToken: 'new' }));
    expect(await processClaimed(claimed, deps)).toBe('failed');
    expect(state.publications.get('p1')).toMatchObject({ status: 'publishing', lockToken: 'new', mediaId: null });
  });

  it('a claim that throws does not stop the token renewal', async () => {
    const { deps } = world({ publish: ok });
    const renewals = vi.fn(async () => []);
    const summary = await runSchedulerTick({ ...deps, claimDue: async () => Promise.reject(new Error('db down')), claimRenewals: renewals });
    expect(summary.claimed).toBe(0);
    expect(renewals).toHaveBeenCalled();
  });
});

// -----------------------------------------------------------------------------
// Token renewal
// -----------------------------------------------------------------------------

describe('token renewal', () => {
  function renewal(adapter: Partial<PublishingAdapter>, accounts: SocialAccount[]) {
    const { state, deps } = world(adapter);
    const renewalDeps: RenewalDeps = {
      publishing: deps.publishing,
      claimRenewals: async () => accounts,
      expireAccounts: async () => 1,
      recordRenewalFailure: deps.recordRenewalFailure,
      log: (event, entry) => state.logs.push(`${event} ${JSON.stringify(entry)}`),
      now: () => new Date(NOW),
    };
    return { state, renewalDeps };
  }
  const verify = async () => ({ externalAccountId: '17841400000000001', accountName: 'hineni.teste', accountType: 'BUSINESS' });

  it('renews a token inside the window and stores it encrypted', async () => {
    const refresh = vi.fn<PublishingAdapter['refresh']>(async () => ({ token: new SecretToken('IGQVJ-new-token'), issuedAt: new Date(NOW), expiresAt: new Date(NOW + 60 * 86_400_000) }));
    const { state, renewalDeps } = renewal({ verify, refresh }, [account({ expiresAt: new Date(NOW + 5 * 86_400_000).toISOString() })]);
    expect(await renewTokens(renewalDeps)).toEqual({ renewed: 1, failed: 0, expired: 1 });
    expect(state.savedTokens).toBe(1);
    expect(state.account).toMatchObject({ status: 'connected', expiresAt: new Date(NOW + 60 * 86_400_000).toISOString(), tokenRefreshedAt: new Date(NOW).toISOString() });
    const logs = state.logs.join('\n');
    expect(logs).toContain('"result":"renewed"');
    expect(logs).not.toContain('IGQVJ-new-token');
    expect(logs).not.toContain(TOKEN_VALUE);
  });

  it('a revoked token asks for a new connection', async () => {
    const { state, renewalDeps } = renewal({ verify: async () => Promise.reject(new PublishingError('token_expired')) }, [account()]);
    expect(await renewTokens(renewalDeps)).toMatchObject({ renewed: 0, failed: 1 });
    expect(state.account).toMatchObject({ status: 'needs_reauth', lastErrorCode: 'token_expired' });
    expect(state.renewalFailures).toEqual([]);
  });

  it('a transient failure is counted and tried later; close to the expiry it asks for a new connection', async () => {
    const down = { verify: async () => Promise.reject(new PublishingError('meta_error', { retryable: true })) };
    const early = renewal(down, [account({ expiresAt: new Date(NOW + 5 * 86_400_000).toISOString(), tokenRefreshFailures: 2 })]);
    await renewTokens(early.renewalDeps);
    expect(early.state.renewalFailures).toEqual([{ failures: 3, giveUp: false }]);
    expect(early.state.account.status).toBe('connected');

    const late = renewal(down, [account({ expiresAt: new Date(NOW + 3_600_000).toISOString() })]);
    await renewTokens(late.renewalDeps);
    expect(late.state.renewalFailures).toEqual([{ failures: 1, giveUp: true }]);
  });

  it('gives up only within the last 24 hours', () => {
    expect(shouldGiveUpRenewal(new Date(NOW + 23 * 3_600_000).toISOString(), new Date(NOW))).toBe(true);
    expect(shouldGiveUpRenewal(new Date(NOW + 25 * 3_600_000).toISOString(), new Date(NOW))).toBe(false);
    expect(shouldGiveUpRenewal(null, new Date(NOW))).toBe(false);
  });

  it('shows the token state for Settings', () => {
    expect(tokenStateOf(account({ expiresAt: new Date(NOW + 30 * 86_400_000).toISOString() }), NOW)).toBe('valid');
    expect(tokenStateOf(account({ expiresAt: new Date(NOW + 9 * 86_400_000).toISOString() }), NOW)).toBe('renewal_due');
    expect(tokenStateOf(account({ expiresAt: new Date(NOW - 1).toISOString() }), NOW)).toBe('reauth_required');
    expect(tokenStateOf(account({ status: 'needs_reauth' }), NOW)).toBe('reauth_required');
    expect(tokenStateOf(account({ expiresAt: null }), NOW)).toBe('valid');
  });
});

// -----------------------------------------------------------------------------
// Internal endpoint, views
// -----------------------------------------------------------------------------

describe('internal endpoint secret', () => {
  const secret = 'x'.repeat(48);
  it('accepts only "Bearer <secret>"', () => {
    expect(isAuthorizedSchedulerRequest(`Bearer ${secret}`, secret)).toBe(true);
    expect(isAuthorizedSchedulerRequest(`Bearer ${secret}x`, secret)).toBe(false);
    expect(isAuthorizedSchedulerRequest(secret, secret)).toBe(false);
    expect(isAuthorizedSchedulerRequest('Bearer ', secret)).toBe(false);
    expect(isAuthorizedSchedulerRequest(null, secret)).toBe(false);
  });
});

describe('views', () => {
  it('shows scheduled and waiting publications', () => {
    const view = publicationView(scheduled({ id: 'p1' }), NOW);
    expect(view).toMatchObject({ status: 'scheduled', stage: 'waiting', errorCode: null, message: null, maxAttempts: MAX_ATTEMPTS, nextRetryAt: null });
    expect(publicationView(publication({ scheduledFor: null }), NOW).maxAttempts).toBeNull();
    expect(publicationView(publication({ status: 'cancelled', lastErrorCode: 'content_reopened' }), NOW)).toMatchObject({ stage: 'failed', errorCode: null });
    expect(publicationView(publication({ status: 'failed', lastErrorCode: 'schedule_missed' }), NOW).message).toBe(publishingErrorMessage('schedule_missed'));
    // The view never carries the lock token.
    expect(JSON.stringify(view)).not.toContain('lock');
  });

  it('derives the calendar status from the publication', () => {
    expect(calendarStatus('approved', 'scheduled')).toBe('scheduled');
    expect(calendarStatus('approved', 'pending')).toBe('scheduled');
    expect(calendarStatus('approved', 'publishing')).toBe('scheduled');
    expect(calendarStatus('approved', 'published')).toBe('published');
    expect(calendarStatus('approved', 'failed')).toBe('approved');
    expect(calendarStatus('approved', null)).toBe('approved');
    expect(calendarStatus('draft', 'scheduled')).toBe('draft');
  });
});
