// Etapa 4.2 — metrics collection, no network and no database: the checkpoint
// policy (windows, missed, story expiry), the failure decisions (a temporary
// failure ends only its checkpoint; only a permanent condition ends the
// collection), null kept apart from 0, the values hash, the per-metric
// fallback, one collection end to end over fakes, and the per-tick budget.

import { describe, expect, it } from 'vitest';
import {
  accountProblem,
  buildSnapshot,
  processClaimedMetrics,
  readMetrics,
  runMetricsPhase,
  valuesOf,
  type InsightsReader,
  type MetricsDeps,
} from '@/lib/insights/collector';
import { canonicalValues, valuesHash } from '@/lib/insights/hash';
import {
  CHECKPOINTS,
  checkpointWindow,
  decideFailure,
  emptyCheckpoint,
  finalStatusOf,
  LONG_TAIL_CHECKPOINT,
  METRICS_POLICY,
  metricsToRequest,
  planNext,
  PRIMARY_CHECKPOINT,
  STORY_CUTOFF_MS,
  STORY_LIFETIME_MS,
} from '@/lib/insights/policy';
import { parseCheckpoints } from '@/lib/insights/repository';
import type { MetricsState, PublicationMetrics, SnapshotInput } from '@/lib/insights/types';
import { INSIGHTS_CATALOG, INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { InsightsReadError, type InsightsErrorCategory, type InsightValue } from '@/lib/publishing/adapters/instagram-insights';
import { PUBLISHING_ERROR_MESSAGES } from '@/lib/publishing/errors';
import { SecretToken, type SocialAccount } from '@/lib/publishing/types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PUBLISHED = new Date('2026-10-05T12:00:00.000Z');
const at = (ms: number) => new Date(PUBLISHED.getTime() + ms);

function row(overrides: Partial<PublicationMetrics> = {}): PublicationMetrics {
  return {
    id: 'metrics-1',
    organizationId: 'org-1',
    publicationId: 'pub-1',
    socialAccountId: 'acc-1',
    platform: 'instagram',
    mediaKind: 'feed',
    mediaId: '18112677050029184',
    externalAccountId: '17841400000000001',
    publishedAt: PUBLISHED.toISOString(),
    source: 'publish',
    status: 'active',
    pauseReason: null,
    pausedAt: null,
    checkpoints: {},
    nextCheckpoint: null,
    nextDueAt: PUBLISHED.toISOString(),
    attemptsTotal: 0,
    lastAttemptAt: null,
    lastErrorCode: null,
    lastPlatformStatus: null,
    lastPlatformCode: null,
    lastPlatformSubcode: null,
    lockedAt: PUBLISHED.toISOString(),
    lockToken: 'lock-1',
    completedAt: null,
    createdAt: PUBLISHED.toISOString(),
    updatedAt: PUBLISHED.toISOString(),
    ...overrides,
  };
}

function account(overrides: Partial<SocialAccount> = {}): SocialAccount {
  return {
    id: 'acc-1',
    organizationId: 'org-1',
    platform: 'instagram',
    externalAccountId: '17841400000000001',
    accountName: 'hineni.digital',
    accountType: 'BUSINESS',
    status: 'connected',
    permissions: ['instagram_business_basic', 'instagram_business_content_publish', INSIGHTS_PERMISSION],
    connectedAt: PUBLISHED.toISOString(),
    connectedBy: null,
    expiresAt: new Date(PUBLISHED.getTime() + 50 * DAY).toISOString(),
    lastVerifiedAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    tokenRefreshedAt: null,
    tokenRefreshAttemptedAt: null,
    tokenRefreshFailures: 0,
    updatedAt: PUBLISHED.toISOString(),
    ...overrides,
  };
}

const answer = (values: Record<string, number | null>): InsightValue[] =>
  Object.entries(values).map(([name, value]) => ({ name, period: 'lifetime', value, breakdown: null }));

const fail = (category: InsightsErrorCategory, detail = {}) => new InsightsReadError(category, detail, 'raw platform text https://graph.instagram.com/x?access_token=abc');

/** Fakes over one in-memory row: record() applies the state like the database does. */
function harness(options: { reader?: InsightsReader['mediaInsights']; account?: SocialAccount | null; token?: () => SecretToken; start?: PublicationMetrics } = {}) {
  let current = options.start ?? row();
  let clock = at(0);
  const snapshots: SnapshotInput[] = [];
  const logs: Record<string, unknown>[] = [];
  const calls = { read: 0, pause: [] as string[], flag: 0, release: 0 };
  const deps: MetricsDeps = {
    reader: {
      mediaInsights: async (token, mediaId, metrics) => {
        calls.read++;
        return (options.reader ?? (async () => answer(Object.fromEntries(metrics.map((m, i) => [m, i])))))(token, mediaId, metrics);
      },
    },
    claim: async () => [current],
    loadAccount: async () => (options.account === undefined ? account() : options.account),
    loadToken: async () => (options.token ?? (() => new SecretToken('IGAA-unit-token')))(),
    record: async (held, state: MetricsState, snapshot) => {
      if (held.lockToken !== current.lockToken || !current.lockToken) return false;
      current = { ...current, ...state, lockToken: null, lockedAt: null };
      if (snapshot && !snapshots.some((s) => s.checkpoint === snapshot.checkpoint)) snapshots.push(snapshot);
      return true;
    },
    release: async () => {
      calls.release++;
      current = { ...current, lockToken: null, lockedAt: null };
    },
    pauseAccount: async (_row, reason) => {
      calls.pause.push(reason);
      current = { ...current, status: 'paused', pauseReason: reason, pausedAt: clock.toISOString(), lockToken: null, lockedAt: null };
      return 1;
    },
    flagAccount: async () => {
      calls.flag++;
    },
    log: (_event, entry) => logs.push(entry),
    now: () => clock,
    random: () => 0.5,
  };
  return {
    deps,
    calls,
    snapshots,
    logs,
    get row() {
      return current;
    },
    /** Moves the clock and claims the row again (as the database would, with a new lock). */
    tick(ms: number) {
      clock = at(ms);
      current = { ...current, lockToken: `lock-${ms}`, lockedAt: clock.toISOString() };
      return processClaimedMetrics(current, deps);
    },
  };
}

describe('checkpoints', () => {
  it('feed 6h/24h/72h/D7/D14/D30 and story 2h/8h/16h/22h, D7 main and D30 long tail', () => {
    expect(CHECKPOINTS.feed.map((c) => c.name)).toEqual(['h6', 'h24', 'h72', 'd7', 'd14', 'd30']);
    expect(CHECKPOINTS.feed.map((c) => c.offsetMs)).toEqual([6 * HOUR, 24 * HOUR, 72 * HOUR, 7 * DAY, 14 * DAY, 30 * DAY]);
    expect(CHECKPOINTS.story.map((c) => c.name)).toEqual(['h2', 'h8', 'h16', 'h22']);
    expect(CHECKPOINTS.story.map((c) => c.offsetMs)).toEqual([2 * HOUR, 8 * HOUR, 16 * HOUR, 22 * HOUR]);
    expect(PRIMARY_CHECKPOINT).toBe('d7');
    expect(LONG_TAIL_CHECKPOINT).toBe('d30');
  });

  it('windows never overlap, a story is never read past its cutoff, and the SQL horizons cover the last deadline', () => {
    for (const kind of ['feed', 'story'] as const) {
      const windows = CHECKPOINTS[kind].map((spec) => checkpointWindow(kind, spec, PUBLISHED));
      for (let i = 1; i < windows.length; i++) expect(windows[i].dueAt.getTime()).toBeGreaterThan(windows[i - 1].deadlineAt.getTime());
      const last = windows[windows.length - 1].deadlineAt.getTime() - PUBLISHED.getTime();
      expect(METRICS_POLICY.horizonMs[kind]).toBeGreaterThanOrEqual(last);
    }
    for (const spec of CHECKPOINTS.story) {
      expect(checkpointWindow('story', spec, PUBLISHED).deadlineAt.getTime() - PUBLISHED.getTime()).toBeLessThanOrEqual(STORY_CUTOFF_MS);
    }
    expect(STORY_CUTOFF_MS).toBeLessThan(STORY_LIFETIME_MS);
    // Mirrored in migration 0023 (invoke_scheduler / claim defaults).
    expect(METRICS_POLICY.horizonMs).toEqual({ feed: 33 * DAY, story: 24 * HOUR });
    expect(METRICS_POLICY.staleAfterMs).toBe(5 * MINUTE);
  });

  it('reposts is never asked for a feed post; story asks every metric not known to be unavailable', () => {
    const feed = metricsToRequest('feed');
    expect(feed).not.toContain('reposts');
    expect(feed).toEqual(Object.entries(INSIGHTS_CATALOG.media.feed).filter(([, s]) => s.status === 'confirmed').map(([n]) => n));
    expect(feed).toHaveLength(10);
    expect(metricsToRequest('story')).toEqual(Object.keys(INSIGHTS_CATALOG.media.story));
  });
});

describe('planNext', () => {
  const plan = (kind: 'feed' | 'story', ms: number, checkpoints = {}) => planNext({ kind, publishedAt: PUBLISHED, checkpoints }, at(ms));

  it('a new post waits for 6 h, then collects it inside its window', () => {
    expect(plan('feed', 0).next).toMatchObject({ action: 'wait', window: { checkpoint: 'h6', dueAt: at(6 * HOUR) } });
    expect(plan('feed', 6 * HOUR + MINUTE).next).toMatchObject({ action: 'collect', window: { checkpoint: 'h6', deadlineAt: at(9 * HOUR) } });
  });

  it('a checkpoint past its window is missed, never collected late', () => {
    const { checkpoints, next } = plan('feed', 10 * HOUR);
    expect(checkpoints.h6).toMatchObject({ status: 'missed', attempts: 0 });
    expect(next).toMatchObject({ action: 'wait', window: { checkpoint: 'h24' } });
  });

  it('an old story ends expired_uncollected without a call; an old post too', () => {
    const story = plan('story', 2 * DAY);
    expect(story.next).toEqual({ action: 'finish', status: 'expired_uncollected' });
    expect(Object.values(story.checkpoints).map((c) => c.status)).toEqual(['missed', 'missed', 'missed', 'missed']);
    expect(plan('feed', 40 * DAY).next).toEqual({ action: 'finish', status: 'expired_uncollected' });
  });

  it('ends completed when at least one checkpoint was collected', () => {
    const collected = { ...emptyCheckpoint(), status: 'collected' as const, attempts: 1 };
    expect(plan('story', 2 * DAY, { h2: collected }).next).toEqual({ action: 'finish', status: 'completed' });
    expect(finalStatusOf({})).toBe('expired_uncollected');
  });

  it('nothing is tried on a story after 23h45', () => {
    expect(plan('story', 23 * HOUR + 40 * MINUTE).next).toMatchObject({ action: 'collect', window: { checkpoint: 'h22' } });
    expect(plan('story', 23 * HOUR + 46 * MINUTE).next).toMatchObject({ action: 'finish' });
  });
});

describe('decideFailure', () => {
  const window = checkpointWindow('feed', CHECKPOINTS.feed[0], PUBLISHED); // h6: 6h → 9h
  const decide = (category: InsightsErrorCategory, state = emptyCheckpoint(), now = at(6 * HOUR), kind: 'feed' | 'story' = 'feed', w = window) =>
    decideFailure({ kind, category, state, window: w, now, random: () => 0.5 });

  it('temporary: retried at +10 min then +30 min, then only THIS checkpoint fails', () => {
    const first = decide('temporary');
    expect(first).toMatchObject({ action: 'retry', at: at(6 * HOUR + 10 * MINUTE), state: { status: 'pending', attempts: 1, error: 'temporary' } });
    const second = decide('temporary', { ...emptyCheckpoint(), attempts: 1 });
    expect(second).toMatchObject({ action: 'retry', at: at(6 * HOUR + 30 * MINUTE), state: { attempts: 2 } });
    expect(decide('temporary', { ...emptyCheckpoint(), attempts: 2 })).toMatchObject({ action: 'checkpoint_ended', state: { status: 'failed', attempts: 3 } });
    expect(decide('unknown', { ...emptyCheckpoint(), attempts: 2 }).action).toBe('checkpoint_ended');
  });

  it('a retry never goes past the window', () => {
    expect(decide('temporary', emptyCheckpoint(), at(9 * HOUR - 5 * MINUTE))).toMatchObject({ action: 'checkpoint_ended', state: { status: 'failed' } });
  });

  it('jitter stays within ±20 %', () => {
    const low = decideFailure({ kind: 'feed', category: 'temporary', state: emptyCheckpoint(), window, now: at(6 * HOUR), random: () => 0 });
    const high = decideFailure({ kind: 'feed', category: 'temporary', state: emptyCheckpoint(), window, now: at(6 * HOUR), random: () => 0.999 });
    expect(low).toMatchObject({ action: 'retry', at: at(6 * HOUR + 8 * MINUTE) });
    expect(high.action === 'retry' && high.at.getTime()).toBeLessThanOrEqual(at(6 * HOUR + 12 * MINUTE).getTime());
  });

  it('media_unavailable is permanent; insufficient_audience and metric_unsupported end only the checkpoint', () => {
    expect(decide('media_unavailable')).toMatchObject({ action: 'fail', state: { status: 'failed', error: 'media_unavailable' } });
    expect(decide('insufficient_audience')).toMatchObject({ action: 'checkpoint_ended', state: { status: 'insufficient_audience' } });
    expect(decide('metric_unsupported')).toMatchObject({ action: 'checkpoint_ended', state: { status: 'failed', error: 'metric_unsupported' } });
  });

  it('token and permission pause the account (the token also flags it)', () => {
    expect(decide('token_invalid')).toEqual({ action: 'pause', reason: 'token_invalid', flagAccount: true });
    expect(decide('missing_permission')).toEqual({ action: 'pause', reason: 'missing_permission', flagAccount: false });
  });

  it('rate limit: put off 30 min (story 10 min), not an attempt, at most 4 times', () => {
    expect(decide('rate_limited')).toMatchObject({ action: 'retry', at: at(6 * HOUR + 30 * MINUTE), state: { attempts: 0, deferrals: 1 } });
    expect(decide('rate_limited', { ...emptyCheckpoint(), deferrals: 4 })).toMatchObject({ action: 'checkpoint_ended', state: { status: 'failed', deferrals: 5 } });
    const story = checkpointWindow('story', CHECKPOINTS.story[0], PUBLISHED);
    expect(decide('rate_limited', emptyCheckpoint(), at(2 * HOUR), 'story', story)).toMatchObject({ action: 'retry', at: at(2 * HOUR + 10 * MINUTE) });
  });
});

describe('values', () => {
  it('a metric the platform did not return is null, never 0; 0 stays 0', () => {
    expect(valuesOf(['reach', 'likes', 'saved'], answer({ reach: 0, likes: null }))).toEqual({ reach: 0, likes: null, saved: null });
  });

  it('the hash is canonical (key order) and tells null from 0', () => {
    expect(canonicalValues({ b: 1, a: null })).toBe('{"a":null,"b":1}');
    expect(valuesHash({ a: 1, b: 2 })).toBe(valuesHash({ b: 2, a: 1 }));
    expect(valuesHash({ a: null })).not.toBe(valuesHash({ a: 0 }));
    expect(valuesHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a snapshot keeps the api and catalog versions, the age and whether it is complete', () => {
    const window = checkpointWindow('feed', CHECKPOINTS.feed[3], PUBLISHED);
    const snapshot = buildSnapshot({ publishedAt: PUBLISHED.toISOString() }, window, ['reach', 'likes'], { values: { reach: 10, likes: null }, unsupported: [] }, at(7 * DAY + HOUR));
    expect(snapshot).toMatchObject({
      checkpoint: 'd7',
      apiVersion: 'v25.0',
      catalogVersion: INSIGHTS_CATALOG.version,
      ageSeconds: (7 * DAY + HOUR) / 1000,
      complete: false,
      metricValues: { reach: 10, likes: null },
    });
  });

  it('checkpoints read from the database keep only well-formed entries', () => {
    expect(parseCheckpoints({ h6: { status: 'collected', attempts: 1, deferrals: 0, error: null, at: 'x' }, bad: { status: 'nope' }, 'Bad Key': {} })).toEqual({
      h6: { status: 'collected', attempts: 1, deferrals: 0, error: null, at: 'x' },
    });
    expect(parseCheckpoints(null)).toEqual({});
  });
});

describe('readMetrics', () => {
  const token = new SecretToken('IGAA-unit-token');

  it('one call when every metric is accepted', async () => {
    let calls = 0;
    const reader: InsightsReader = { mediaInsights: async (_t, _m, metrics) => (calls++, answer(Object.fromEntries(metrics.map((m) => [m, 5])))) };
    expect(await readMetrics(reader, token, '1', ['reach', 'likes'])).toEqual({ values: { reach: 5, likes: 5 }, unsupported: [], calls: 1 });
    expect(calls).toBe(1);
  });

  it('a refused metric: each one alone, the refused ones null and listed', async () => {
    const reader: InsightsReader = {
      mediaInsights: async (_t, _m, metrics) => {
        if (metrics.includes('reposts')) throw fail('metric_unsupported', { status: 400, code: 100 });
        return answer(Object.fromEntries(metrics.map((m) => [m, 3])));
      },
    };
    expect(await readMetrics(reader, token, '1', ['reach', 'reposts', 'likes'])).toEqual({ values: { reach: 3, reposts: null, likes: 3 }, unsupported: ['reposts'], calls: 4 });
  });

  it('every metric refused → metric_unsupported; another failure stops the fallback', async () => {
    const refuse: InsightsReader = { mediaInsights: async () => Promise.reject(fail('metric_unsupported', { code: 100 })) };
    await expect(readMetrics(refuse, token, '1', ['a', 'b'])).rejects.toMatchObject({ category: 'metric_unsupported' });
    let n = 0;
    const thenDown: InsightsReader = { mediaInsights: async () => Promise.reject(n++ === 0 ? fail('metric_unsupported') : fail('temporary')) };
    await expect(readMetrics(thenDown, token, '1', ['a', 'b'])).rejects.toMatchObject({ category: 'temporary' });
  });
});

describe('accountProblem', () => {
  const r = row();
  it('pauses for a disconnected, changed, expired or permission-less account', () => {
    const now = at(6 * HOUR);
    expect(accountProblem(account(), r, now)).toBeNull();
    expect(accountProblem(null, r, now)).toBe('account_disconnected');
    expect(accountProblem(account({ status: 'disconnected' }), r, now)).toBe('account_disconnected');
    expect(accountProblem(account({ externalAccountId: '999' }), r, now)).toBe('account_changed');
    expect(accountProblem(account({ id: 'acc-2' }), r, now)).toBe('account_changed');
    expect(accountProblem(account({ status: 'needs_reauth' }), r, now)).toBe('token_invalid');
    expect(accountProblem(account({ expiresAt: at(HOUR).toISOString() }), r, now)).toBe('token_invalid');
    expect(accountProblem(account({ permissions: ['instagram_business_basic'] }), r, now)).toBe('missing_permission');
  });
});

describe('processClaimedMetrics', () => {
  it('plans without a call, collects at 6 h with the snapshot, then waits for 24 h', async () => {
    const h = harness();
    expect(await h.tick(0)).toEqual({ result: 'waiting' });
    expect(h.calls.read).toBe(0);
    expect(h.row).toMatchObject({ status: 'active', nextCheckpoint: 'h6', nextDueAt: at(6 * HOUR).toISOString() });

    expect(await h.tick(6 * HOUR + MINUTE)).toEqual({ result: 'collected' });
    expect(h.calls.read).toBe(1);
    expect(h.snapshots).toHaveLength(1);
    expect(h.snapshots[0]).toMatchObject({ checkpoint: 'h6', apiVersion: 'v25.0', requestedMetrics: metricsToRequest('feed'), complete: true });
    expect(h.snapshots[0].metricValues.reach).toBe(0); // a real 0 stays 0
    expect(h.row).toMatchObject({ status: 'active', nextCheckpoint: 'h24', attemptsTotal: 1, lastErrorCode: null, checkpoints: { h6: { status: 'collected', attempts: 1 } } });
  });

  it('temporary failures at 6 h and 24 h do NOT stop 72 h, D7, D14 and D30', async () => {
    let down = true;
    const h = harness({
      reader: async (_t, _m, metrics) => {
        if (down) throw fail('temporary', { status: 500, code: 2 });
        return answer(Object.fromEntries(metrics.map((m) => [m, 1])));
      },
    });
    await h.tick(0);
    // h6: 3 attempts, then that checkpoint fails.
    expect(await h.tick(6 * HOUR + MINUTE)).toEqual({ result: 'retry_scheduled', category: 'temporary' });
    await h.tick(6 * HOUR + 20 * MINUTE);
    expect(await h.tick(7 * HOUR)).toEqual({ result: 'checkpoint_ended', category: 'temporary' });
    expect(h.row).toMatchObject({ status: 'active', nextCheckpoint: 'h24', checkpoints: { h6: { status: 'failed', attempts: 3 } } });
    // h24: same.
    await h.tick(24 * HOUR + MINUTE);
    await h.tick(24 * HOUR + 20 * MINUTE);
    await h.tick(25 * HOUR);
    expect(h.row).toMatchObject({ status: 'active', nextCheckpoint: 'h72', lastErrorCode: 'temporary', lastPlatformStatus: 500, lastPlatformCode: 2 });
    // The platform is back: every later checkpoint is collected normally.
    down = false;
    for (const ms of [72 * HOUR + MINUTE, 7 * DAY + MINUTE, 14 * DAY + MINUTE, 30 * DAY + MINUTE]) expect(await h.tick(ms)).toEqual({ result: 'collected' });
    expect(h.row).toMatchObject({ status: 'completed', nextDueAt: null });
    expect(h.snapshots.map((s) => s.checkpoint)).toEqual(['h72', 'd7', 'd14', 'd30']);
    expect(h.calls.read).toBe(10); // 3 + 3 + 4: finite
  });

  it('media that never answers (HTTP 500 / code 2) costs a finite number of calls', async () => {
    const h = harness({ reader: async () => Promise.reject(fail('temporary', { status: 500, code: 2 })) });
    await h.tick(0);
    for (let ms = 6 * HOUR; ms < 40 * DAY && h.row.status === 'active'; ms = Math.max(ms + MINUTE, Date.parse(h.row.nextDueAt!) - PUBLISHED.getTime())) await h.tick(ms);
    expect(h.row.status).toBe('expired_uncollected');
    expect(h.calls.read).toBe(6 * METRICS_POLICY.maxAttempts);
    expect(Object.values(h.row.checkpoints).every((c) => c.status === 'failed')).toBe(true);
  });

  it('media_unavailable ends the collection as failed, keeping its history', async () => {
    const h = harness({ start: row({ checkpoints: { h6: { status: 'collected', attempts: 1, deferrals: 0, error: null, at: at(6 * HOUR).toISOString() } } }), reader: async () => Promise.reject(fail('media_unavailable', { status: 400, code: 100, subcode: 33 })) });
    expect(await h.tick(24 * HOUR + MINUTE)).toEqual({ result: 'failed', category: 'media_unavailable' });
    expect(h.row).toMatchObject({ status: 'failed', nextDueAt: null, lastErrorCode: 'media_unavailable', lastPlatformSubcode: 33, checkpoints: { h6: { status: 'collected' }, h24: { status: 'failed' } } });
    expect(h.row.completedAt).not.toBeNull();
  });

  it('an account that cannot be read pauses the collection without calling the platform', async () => {
    for (const [acc, reason] of [
      [account({ permissions: ['instagram_business_basic'] }), 'missing_permission'],
      [account({ status: 'needs_reauth' }), 'token_invalid'],
      [null, 'account_disconnected'],
      [account({ externalAccountId: '17841400000000999' }), 'account_changed'],
    ] as const) {
      const h = harness({ account: acc });
      await h.tick(6 * HOUR + MINUTE);
      expect(h.calls.read).toBe(0);
      expect(h.calls.pause).toEqual([reason]);
      expect(h.row).toMatchObject({ status: 'paused', pauseReason: reason });
    }
  });

  it('a token that does not decrypt, or that Meta rejects, flags the account and pauses', async () => {
    const unreadable = harness({ token: () => { throw new Error('bad key'); } });
    await unreadable.tick(6 * HOUR + MINUTE);
    expect(unreadable.calls).toMatchObject({ read: 0, flag: 1, pause: ['token_invalid'] });
    const rejected = harness({ reader: async () => Promise.reject(fail('token_invalid', { status: 400, code: 190 })) });
    expect(await rejected.tick(6 * HOUR + MINUTE)).toEqual({ result: 'paused', category: 'token_invalid' });
    expect(rejected.calls).toMatchObject({ flag: 1, pause: ['token_invalid'] });
  });

  it('insufficient audience ends the checkpoint without retry; the next one goes on', async () => {
    const h = harness({ reader: async () => Promise.reject(fail('insufficient_audience', { code: 10, hint: 'not_enough_viewers' })) });
    expect(await h.tick(6 * HOUR + MINUTE)).toEqual({ result: 'checkpoint_ended', category: 'insufficient_audience' });
    expect(h.row).toMatchObject({ status: 'active', nextCheckpoint: 'h24', checkpoints: { h6: { status: 'insufficient_audience', attempts: 1 } } });
  });

  it('a story past its window is closed without a call, even while paused', async () => {
    const h = harness({ start: row({ mediaKind: 'story', status: 'paused', pauseReason: 'token_invalid', pausedAt: at(HOUR).toISOString() }) });
    expect(await h.tick(25 * HOUR)).toEqual({ result: 'finished' });
    expect(h.calls.read).toBe(0);
    expect(h.row).toMatchObject({ status: 'expired_uncollected', nextDueAt: null });
  });

  it('a claim that lost its lock writes nothing', async () => {
    const h = harness();
    const stale = { ...h.row, lockToken: 'someone-else' };
    expect(await processClaimedMetrics(stale, h.deps)).toEqual({ result: 'lock_lost' });
    expect(h.snapshots).toHaveLength(0);
  });

  it('logs ids, categories and numbers — never a token, a URL or the platform message', async () => {
    const h = harness({ reader: async () => Promise.reject(fail('temporary', { status: 500, code: 2 })) });
    await h.tick(6 * HOUR + MINUTE);
    const text = JSON.stringify(h.logs);
    expect(text).toContain('"category":"temporary"');
    expect(text).not.toMatch(/IGAA|access_token|https?:|raw platform/);
  });
});

describe('runMetricsPhase', () => {
  function phase(rows: PublicationMetrics[], options: { reader?: InsightsReader['mediaInsights']; stepMs?: number } = {}) {
    let clock = at(6 * HOUR + MINUTE).getTime();
    const released: string[] = [];
    const recorded: string[] = [];
    let reads = 0;
    const deps: MetricsDeps = {
      reader: { mediaInsights: async (...args) => (reads++, (options.reader ?? (async () => answer({ reach: 1 })))(...args)) },
      claim: async () => rows,
      loadAccount: async (r) => account({ id: r.socialAccountId }),
      loadToken: async () => new SecretToken('IGAA-unit-token'),
      record: async (r) => (recorded.push(r.id), true),
      release: async (r) => void released.push(r.id),
      pauseAccount: async () => 1,
      flagAccount: async () => undefined,
      log: () => undefined,
      now: () => new Date((clock += options.stepMs ?? 0)),
      random: () => 0.5,
    };
    return { deps, released, recorded, reads: () => reads };
  }

  it('stops starting collections when the time budget is spent (the rest is given back)', async () => {
    const rows = Array.from({ length: 6 }, (_, i) => row({ id: `m${i}` }));
    const p = phase(rows, { stepMs: 7_000 });
    const summary = await runMetricsPhase(p.deps, { concurrency: 1, timeBudgetMs: 60_000 });
    expect(summary.claimed).toBe(6);
    expect(summary.released).toBeGreaterThan(0);
    expect(summary.collected + summary.released).toBe(6);
  });

  it('a rate-limited account: its other rows wait for the next tick', async () => {
    const rows = [row({ id: 'a1' }), row({ id: 'a2' }), row({ id: 'b1', socialAccountId: 'acc-2' })];
    const p = phase(rows, { reader: async (_t, mediaId) => (mediaId === 'x' ? answer({}) : Promise.reject(fail('rate_limited', { code: 4 }))) });
    const summary = await runMetricsPhase(p.deps, { concurrency: 1, timeBudgetMs: 60_000 });
    expect(summary).toMatchObject({ claimed: 3, retryScheduled: 2, released: 1 });
    expect(p.released).toEqual(['a2']);
  });

  it('runs at most `concurrency` collections at a time', async () => {
    let running = 0;
    let peak = 0;
    const rows = Array.from({ length: 5 }, (_, i) => row({ id: `c${i}` }));
    const p = phase(rows, {
      reader: async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return answer({ reach: 1 });
      },
    });
    const summary = await runMetricsPhase(p.deps, { concurrency: 2, timeBudgetMs: 60_000 });
    expect(summary.collected).toBe(5);
    expect(peak).toBe(2);
  });
});

describe('account switch', () => {
  it('has its own message (no silent switch of account)', () => {
    expect(PUBLISHING_ERROR_MESSAGES.account_mismatch).toMatch(/outra conta do Instagram/);
  });
});
