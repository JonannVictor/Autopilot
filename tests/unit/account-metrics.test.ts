// Etapa 4.3 — daily account metrics, no network and no database: the date
// math in the organization's zone (São Paulo, New York and Sydney, with their
// daylight-saving days), metric_date and the day window, the 06:00 plan, the
// settled-data rule (T-7…T-3), the failure decisions (retry, rate limit with
// and without Meta's header, 80002, pause), null kept apart from 0, the raw
// follows_and_unfollows breakdown (derived columns only when confirmed), the
// hash, one run end to end over fakes (dedupe, partial failure, pause,
// reconnection) and the per-tick budget.

import { describe, expect, it, vi } from 'vitest';
import {
  accountReaderOf,
  accountValuesHash,
  buildWrites,
  processClaimedAccountMetrics,
  readDay,
  runAccountMetricsPhase,
  type AccountInsightsReader,
  type AccountMetricsDeps,
} from '@/lib/insights/account-collector';
import {
  ACCOUNT_METRICS_POLICY,
  addDays,
  datesToCollect,
  dayWindow,
  decideAccountFailure,
  isMetricDate,
  localDateOf,
  oldestDateOf,
  planAccountRun,
  rateLimitDelayMs,
  runAtOf,
} from '@/lib/insights/account-policy';
import { accountMetricsStatusView } from '@/lib/insights/account-repository';
import type { AccountMetricSnapshot, AccountMetricsCollection, AccountRunState, AccountSnapshotWrite } from '@/lib/insights/account-types';
import { canonicalJson } from '@/lib/insights/hash';
import { InstagramAdapter, classifyInstagramError } from '@/lib/publishing/adapters/instagram';
import { ACCOUNT_FOLLOWS_BREAKDOWN, accountTotalMetrics, INSIGHTS_CATALOG, INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { classifyInsightsError, InsightsReadError, regainAccessMsOf, type InsightsErrorCategory, type InsightValue } from '@/lib/publishing/adapters/instagram-insights';
import { SecretToken, type SocialAccount } from '@/lib/publishing/types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SP = 'America/Sao_Paulo';
const NY = 'America/New_York';
const SYD = 'Australia/Sydney';
const TOKEN_VALUE = 'IGAAunit-account-token-0123456789abcdef';
const IG_ID = '17841400000000001';

// -----------------------------------------------------------------------------
// Time zones, metric_date and the day window
// -----------------------------------------------------------------------------

describe('metric_date and the day window, in the organization zone', () => {
  it('the civil day of an instant depends on the zone, never on the server', () => {
    const instant = new Date('2026-10-10T02:30:00.000Z');
    expect(localDateOf(instant, SP)).toBe('2026-10-09'); // 23:30 BRT
    expect(localDateOf(instant, 'UTC')).toBe('2026-10-10');
    expect(localDateOf(instant, SYD)).toBe('2026-10-10'); // 13:30 AEDT
    expect(localDateOf(instant, 'America/Los_Angeles')).toBe('2026-10-09');
  });

  it('São Paulo (no daylight saving): 24 h window from 03:00 UTC', () => {
    const { since, until } = dayWindow('2026-10-07', SP);
    expect(since.toISOString()).toBe('2026-10-07T03:00:00.000Z');
    expect(until.toISOString()).toBe('2026-10-08T03:00:00.000Z');
    expect(runAtOf('2026-10-10', SP).toISOString()).toBe('2026-10-10T09:00:00.000Z');
  });

  it('New York: the spring-forward day has 23 h, the fall-back day 25 h; 06:00 stays 06:00 local', () => {
    const spring = dayWindow('2026-03-08', NY);
    expect(spring.since.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(spring.until.toISOString()).toBe('2026-03-09T04:00:00.000Z');
    expect(spring.until.getTime() - spring.since.getTime()).toBe(23 * HOUR);
    const fall = dayWindow('2026-11-01', NY);
    expect(fall.until.getTime() - fall.since.getTime()).toBe(25 * HOUR);
    expect(runAtOf('2026-03-08', NY).toISOString()).toBe('2026-03-08T10:00:00.000Z'); // EDT
    expect(runAtOf('2026-03-07', NY).toISOString()).toBe('2026-03-07T11:00:00.000Z'); // EST
    expect(runAtOf('2026-11-01', NY).toISOString()).toBe('2026-11-01T11:00:00.000Z');
  });

  it('Sydney (southern hemisphere): 25 h in April, 23 h in October', () => {
    const april = dayWindow('2026-04-05', SYD);
    expect(april.until.getTime() - april.since.getTime()).toBe(25 * HOUR);
    const october = dayWindow('2026-10-04', SYD);
    expect(october.until.getTime() - october.since.getTime()).toBe(23 * HOUR);
    expect(october.since.toISOString()).toBe('2026-10-03T14:00:00.000Z');
  });

  it('consecutive windows tile the time line (no gap, no overlap)', () => {
    for (const zone of [SP, NY, SYD, 'UTC']) {
      let date = '2026-03-01';
      for (let i = 0; i < 300; i++) {
        const next = addDays(date, 1);
        expect(dayWindow(date, zone).until.getTime()).toBe(dayWindow(next, zone).since.getTime());
        date = next;
      }
    }
  });

  it('calendar arithmetic on civil dates', () => {
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(oldestDateOf('2026-10-10')).toBe('2026-10-03');
    expect(isMetricDate('2026-02-29')).toBe(false);
    expect(isMetricDate('2028-02-29')).toBe(true);
    expect(isMetricDate('2026-10-1')).toBe(false);
  });
});

describe('the daily plan: 06:00 local, once a day', () => {
  it('before 06:00 → wait for today 06:00; after → run today; already ran → wait for tomorrow', () => {
    expect(planAccountRun({ lastRunDate: null, timeZone: SP }, new Date('2026-10-10T08:59:00.000Z'))).toEqual({ action: 'wait', at: new Date('2026-10-10T09:00:00.000Z') });
    expect(planAccountRun({ lastRunDate: '2026-10-09', timeZone: SP }, new Date('2026-10-10T09:00:00.000Z'))).toEqual({ action: 'run', runDate: '2026-10-10' });
    expect(planAccountRun({ lastRunDate: '2026-10-10', timeZone: SP }, new Date('2026-10-10T20:00:00.000Z'))).toEqual({ action: 'wait', at: new Date('2026-10-11T09:00:00.000Z') });
  });

  it('the same instant is another day in another zone', () => {
    const now = new Date('2026-10-10T13:00:00.000Z');
    expect(planAccountRun({ lastRunDate: null, timeZone: SP }, now)).toEqual({ action: 'run', runDate: '2026-10-10' }); // 10:00 BRT
    // 00:00 AEDT of 11/10 in Sydney: that day's 06:00 has not come.
    expect(planAccountRun({ lastRunDate: null, timeZone: SYD }, now)).toEqual({ action: 'wait', at: new Date('2026-10-10T19:00:00.000Z') });
  });

  it('Sydney at local midnight waits until 06:00', () => {
    const plan = planAccountRun({ lastRunDate: '2026-10-10', timeZone: SYD }, new Date('2026-10-10T13:30:00.000Z'));
    expect(plan).toEqual({ action: 'wait', at: new Date('2026-10-10T19:00:00.000Z') });
  });

  it('a daylight-saving day in New York still runs at 06:00 local', () => {
    const plan = planAccountRun({ lastRunDate: '2026-03-07', timeZone: NY }, new Date('2026-03-08T09:59:00.000Z'));
    expect(plan).toEqual({ action: 'wait', at: new Date('2026-03-08T10:00:00.000Z') });
  });
});

describe('settled data only: insights of T-7…T-3, counts of T-1', () => {
  it('a normal day reads only T-3 (older days settled), and the counts of T-1', () => {
    const stored = new Map<string, { countsCollected: boolean; settled: boolean }>();
    for (const back of [4, 5, 6, 7]) stored.set(addDays('2026-10-10', -back), { countsCollected: true, settled: true });
    expect(datesToCollect('2026-10-10', stored)).toEqual({ countsDate: '2026-10-09', insightDates: ['2026-10-07'] });
  });

  it('the first run (nothing stored) reads T-7…T-3, oldest first', () => {
    expect(datesToCollect('2026-10-10', new Map())).toEqual({
      countsDate: '2026-10-09',
      insightDates: ['2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07'],
    });
  });

  it('never T-2 or T-1 (not settled yet), never a settled day again, never counts twice', () => {
    const stored = new Map([
      ['2026-10-09', { countsCollected: true, settled: false }],
      ['2026-10-07', { countsCollected: true, settled: true }],
      ['2026-10-05', { countsCollected: false, settled: true }],
    ]);
    const wanted = datesToCollect('2026-10-10', stored);
    expect(wanted.countsDate).toBeNull();
    expect(wanted.insightDates).toEqual(['2026-10-03', '2026-10-04', '2026-10-06']);
    expect(wanted.insightDates).not.toContain('2026-10-08');
    // T-3 read at 06:00 of T ended 54 h before: past Meta's 48 h delay.
    expect(runAtOf('2026-10-10', SP).getTime() - dayWindow('2026-10-07', SP).until.getTime()).toBe(54 * HOUR);
    expect(ACCOUNT_METRICS_POLICY.settleDays).toBe(3);
  });
});

// -----------------------------------------------------------------------------
// Failures and the rate limit
// -----------------------------------------------------------------------------

describe('failure decisions', () => {
  const now = new Date('2026-10-10T09:00:00.000Z');
  const fresh = { attempts: 0, deferrals: 0 };

  it('temporary / unknown: +15 min, +60 min (±20 %), then only the run ends', () => {
    const first = decideAccountFailure({ category: 'temporary', counters: fresh, now, random: () => 0.5 });
    expect(first).toEqual({ action: 'retry', at: new Date(now.getTime() + 15 * MINUTE), counters: { attempts: 1, deferrals: 0 } });
    const second = decideAccountFailure({ category: 'unknown', counters: { attempts: 1, deferrals: 0 }, now, random: () => 0 });
    expect(second).toEqual({ action: 'retry', at: new Date(now.getTime() + 48 * MINUTE), counters: { attempts: 2, deferrals: 0 } });
    expect(decideAccountFailure({ category: 'temporary', counters: { attempts: 2, deferrals: 0 }, now })).toEqual({ action: 'end_run', counters: { attempts: 3, deferrals: 0 } });
    expect(decideAccountFailure({ category: 'metric_unsupported', counters: { attempts: 2, deferrals: 0 }, now }).action).toBe('end_run');
  });

  it('rate limit: Meta\'s announced wait (bounded), not an attempt; the 5th deferral ends the run', () => {
    expect(decideAccountFailure({ category: 'rate_limited', retryAfterMs: 12 * MINUTE, counters: fresh, now })).toEqual({
      action: 'retry',
      at: new Date(now.getTime() + 12 * MINUTE),
      counters: { attempts: 0, deferrals: 1 },
    });
    expect(rateLimitDelayMs(undefined)).toBe(60 * MINUTE);
    expect(rateLimitDelayMs(30_000)).toBe(5 * MINUTE);
    expect(rateLimitDelayMs(48 * HOUR)).toBe(6 * HOUR);
    expect(decideAccountFailure({ category: 'rate_limited', counters: { attempts: 2, deferrals: 4 }, now })).toEqual({ action: 'end_run', counters: { attempts: 2, deferrals: 5 } });
  });

  it('token → pause and flag the account; permission → pause only', () => {
    expect(decideAccountFailure({ category: 'token_invalid', counters: fresh, now })).toEqual({ action: 'pause', reason: 'token_invalid', flagAccount: true });
    expect(decideAccountFailure({ category: 'missing_permission', counters: fresh, now })).toEqual({ action: 'pause', reason: 'missing_permission', flagAccount: false });
  });
});

describe('80002 and X-Business-Use-Case-Usage', () => {
  it('80002 is rate_limited for insights (4.2 and 4.3); publishing keeps its own classification', () => {
    expect(classifyInsightsError({ status: 400, code: 80002 })).toBe('rate_limited');
    expect(classifyInsightsError({ status: 400, code: 4 })).toBe('rate_limited');
    expect(classifyInstagramError({ status: 400, code: 80002 })).toEqual({ code: 'meta_error', retryable: false });
  });

  it('only the number (minutes → ms, the largest entry) is read from the header', () => {
    const header = JSON.stringify({ '17841400000000001': [{ type: 'instagram', call_count: 100, total_cputime: 30, total_time: 40, estimated_time_to_regain_access: 7 }, { type: 'instagram', estimated_time_to_regain_access: 12 }] });
    expect(regainAccessMsOf(header)).toBe(12 * MINUTE);
    expect(regainAccessMsOf(JSON.stringify({ x: [{ estimated_time_to_regain_access: 0 }] }))).toBeUndefined();
    expect(regainAccessMsOf('not json')).toBeUndefined();
    expect(regainAccessMsOf(null)).toBeUndefined();
    expect(regainAccessMsOf(JSON.stringify({ x: [{ estimated_time_to_regain_access: 99999 }] }))).toBe(24 * HOUR);
  });

  it('the adapter puts the number on the error, never the header', async () => {
    const usage = JSON.stringify({ [IG_ID]: [{ type: 'instagram', call_count: 101, estimated_time_to_regain_access: 9 }] });
    const fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Application request limit reached', code: 80002, type: 'OAuthException', fbtrace_id: 'Atrace' } }), {
        status: 400,
        headers: { 'content-type': 'application/json', 'x-business-use-case-usage': usage },
      }),
    ) as unknown as typeof globalThis.fetch;
    const adapter = new InstagramAdapter({ appId: '1', appSecret: new SecretToken('secret'), fetch, sleep: async () => undefined });
    const error = await adapter
      .accountInsights(new SecretToken(TOKEN_VALUE), IG_ID, ['reach'], dayWindow('2026-10-07', SP))
      .then(() => null, (caught: unknown) => caught as InsightsReadError);
    if (!error) throw new Error('expected a failure');
    expect(error).toBeInstanceOf(InsightsReadError);
    expect(error.category).toBe('rate_limited');
    expect(error.detail).toMatchObject({ code: 80002, retryAfterMs: 9 * MINUTE });
    const serialized = JSON.stringify({ error, detail: error.detail });
    expect(serialized).not.toContain('call_count');
    expect(serialized).not.toContain(TOKEN_VALUE);
  });

  it('the account call sends the exact window as Unix seconds', async () => {
    const seen: URL[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      seen.push(new URL(String(input)));
      return new Response(JSON.stringify({ data: [{ name: 'reach', period: 'day', total_value: { value: 3 } }] }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const adapter = new InstagramAdapter({ appId: '1', appSecret: new SecretToken('secret'), fetch, sleep: async () => undefined });
    const window = dayWindow('2026-10-07', SP);
    await adapter.accountInsights(new SecretToken(TOKEN_VALUE), IG_ID, accountTotalMetrics(), window);
    expect(seen[0].searchParams.get('since')).toBe(String(window.since.getTime() / 1000));
    expect(seen[0].searchParams.get('until')).toBe(String(window.until.getTime() / 1000));
    expect(seen[0].searchParams.get('metric')).toBe(accountTotalMetrics().join(','));
    expect(seen[0].href).not.toContain(TOKEN_VALUE);
  });
});

// -----------------------------------------------------------------------------
// Reading one day: null ≠ 0, breakdown, derived columns
// -----------------------------------------------------------------------------

type Script = (metrics: readonly string[], options?: { breakdown?: string }) => InsightValue[] | InsightsReadError;

function fakeReader(script: Script, counts = { followersCount: 161, followsCount: 269, mediaCount: 6 }) {
  const calls: { kind: 'insights' | 'counts'; metrics?: string[]; since?: string; breakdown?: string }[] = [];
  const reader: AccountInsightsReader = {
    accountInsights: async (_token, _id, metrics, range, options) => {
      calls.push({ kind: 'insights', metrics: [...metrics], since: range.since.toISOString(), breakdown: options?.breakdown });
      const answer = script(metrics, options);
      if (answer instanceof InsightsReadError) throw answer;
      return answer;
    },
    accountCounts: async () => {
      calls.push({ kind: 'counts' });
      return counts;
    },
  };
  return { reader, calls };
}

const value = (name: string, v: number | null): InsightValue => ({ name, period: 'day', value: v, breakdown: null });
const followsAnswer = (keys: Record<string, number> | null): InsightValue[] => [{ name: 'follows_and_unfollows', period: 'day', value: null, breakdown: keys }];

/** Every total metric = its index (reach = 0), except `saves` (not returned); follows breakdown {FOLLOWER: 3, NON_FOLLOWER: 1}. */
const defaultScript: Script = (metrics, options) =>
  options?.breakdown ? followsAnswer({ FOLLOWER: 3, NON_FOLLOWER: 1 }) : metrics.filter((m) => m !== 'saves').map((m, i) => value(m, i));

describe('reading one day', () => {
  const token = new SecretToken(TOKEN_VALUE);
  const window = dayWindow('2026-10-07', SP);

  it('one combined call + one breakdown call; null (not returned) ≠ 0; the raw breakdown is kept; follows/unfollows null while unverified', async () => {
    const { reader, calls } = fakeReader(defaultScript);
    const { part, calls: count } = await readDay(reader, token, IG_ID, window);
    expect(count).toBe(2);
    expect(calls.map((c) => c.metrics)).toEqual([accountTotalMetrics(), ['follows_and_unfollows']]);
    expect(calls[1].breakdown).toBe('follow_type');
    expect(part.values.reach).toBe(0);
    expect(part.values.saves).toBeNull();
    expect(part.unavailable).toEqual({ saves: 'not_returned' });
    expect(part.breakdowns).toEqual({ follows_and_unfollows: { follow_type: { FOLLOWER: 3, NON_FOLLOWER: 1 } } });
    expect(ACCOUNT_FOLLOWS_BREAKDOWN.semantics).toBe('unverified');
    expect(part.values.follows).toBeNull();
    expect(part.values.unfollows).toBeNull();
    expect(part.since).toBe(window.since.toISOString());
    expect(part.until).toBe(window.until.toISOString());
  });

  it('confirmed semantics: FOLLOWER → follows, NON_FOLLOWER → unfollows; a missing key stays null, never 0', async () => {
    const { reader } = fakeReader((metrics, options) => (options?.breakdown ? followsAnswer({ FOLLOWER: 3 }) : defaultScript(metrics, options)));
    const { part } = await readDay(reader, token, IG_ID, window, { followsSemantics: 'confirmed' });
    expect(part.values.follows).toBe(3);
    expect(part.values.unfollows).toBeNull();
  });

  it('an empty breakdown is {} (read, no keys) — different from not read', async () => {
    const empty = fakeReader((metrics, options) => (options?.breakdown ? followsAnswer(null) : defaultScript(metrics, options)));
    expect((await readDay(empty.reader, token, IG_ID, window)).part.breakdowns).toEqual({ follows_and_unfollows: { follow_type: {} } });
    const absent = fakeReader((metrics, options) => (options?.breakdown ? [] : defaultScript(metrics, options)));
    const { part } = await readDay(absent.reader, token, IG_ID, window);
    expect(part.breakdowns).toEqual({});
    expect(part.unavailable.follows_and_unfollows).toBe('not_returned');
  });

  it('a refused metric is asked alone: the others keep their numbers', async () => {
    const { reader, calls } = fakeReader((metrics, options) => {
      if (options?.breakdown) return followsAnswer({});
      if (metrics.includes('reposts')) return new InsightsReadError('metric_unsupported', { status: 400, code: 100 });
      return metrics.map((m) => value(m, 5));
    });
    const { part, calls: count } = await readDay(reader, token, IG_ID, window);
    expect(part.values.reposts).toBeNull();
    expect(part.unavailable.reposts).toBe('metric_unsupported');
    expect(part.values.reach).toBe(5);
    expect(count).toBe(1 + accountTotalMetrics().length + 1);
    expect(calls).toHaveLength(count);
  });

  it('every metric refused → a failure (the day stays pending, nothing settled with nulls)', async () => {
    const { reader } = fakeReader((_metrics, options) => (options?.breakdown ? followsAnswer({}) : new InsightsReadError('metric_unsupported', { status: 400, code: 100 })));
    await expect(readDay(reader, token, IG_ID, window)).rejects.toMatchObject({ category: 'metric_unsupported' });
  });

  it('insufficient audience: nulls with that reason (not an error)', async () => {
    const { reader } = fakeReader(() => new InsightsReadError('insufficient_audience', { status: 400, code: 10, hint: 'not_enough_viewers' }));
    const { part } = await readDay(reader, token, IG_ID, window);
    expect(Object.values(part.values).every((v) => v === null)).toBe(true);
    expect(part.unavailable.reach).toBe('insufficient_audience');
    expect(part.unavailable.follows_and_unfollows).toBe('insufficient_audience');
  });

  it('the hash: canonical (key order does not matter), null ≠ 0, the breakdown counts', () => {
    expect(canonicalJson({ b: 1, a: { d: null, c: [2, undefined] } })).toBe('{"a":{"c":[2,null],"d":null},"b":1}');
    const values = Object.fromEntries([...accountTotalMetrics(), 'follows', 'unfollows'].map((m) => [m, 1])) as never;
    const counts = { collectedAt: 'x', followersCount: 161, followsCount: 1, mediaCount: 1 };
    const one = accountValuesHash(counts, { values, breakdowns: {}, unavailable: {} });
    expect(one).toMatch(/^[0-9a-f]{64}$/);
    expect(accountValuesHash({ ...counts, collectedAt: 'other time' }, { values, breakdowns: {}, unavailable: {} })).toBe(one);
    expect(accountValuesHash({ ...counts, followersCount: 0 }, { values, breakdowns: {}, unavailable: {} })).not.toBe(accountValuesHash({ ...counts, followersCount: null }, { values, breakdowns: {}, unavailable: {} }));
    expect(accountValuesHash(counts, { values, breakdowns: { follows_and_unfollows: { follow_type: { FOLLOWER: 1 } } }, unavailable: {} })).not.toBe(one);
  });
});

// -----------------------------------------------------------------------------
// One run end to end over fakes
// -----------------------------------------------------------------------------

function collection(overrides: Partial<AccountMetricsCollection> = {}): AccountMetricsCollection {
  return {
    id: 'amc-1',
    organizationId: 'org-1',
    socialAccountId: 'acc-1',
    platform: 'instagram',
    externalAccountId: IG_ID,
    status: 'active',
    pauseReason: null,
    pausedAt: null,
    nextDueAt: '2026-10-10T09:00:00.000Z',
    runDate: null,
    runAttempts: 0,
    runDeferrals: 0,
    lastRunDate: null,
    lastCollectedAt: null,
    lastAttemptAt: null,
    lastErrorCode: null,
    lastPlatformStatus: null,
    lastPlatformCode: null,
    lastPlatformSubcode: null,
    lockedAt: '2026-10-10T09:00:00.000Z',
    lockToken: 'lock-1',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

function socialAccount(overrides: Partial<SocialAccount> = {}): SocialAccount {
  return {
    id: 'acc-1',
    organizationId: 'org-1',
    platform: 'instagram',
    externalAccountId: IG_ID,
    accountName: 'hineni.teste',
    accountType: 'BUSINESS',
    status: 'connected',
    permissions: ['instagram_business_basic', 'instagram_business_content_publish', INSIGHTS_PERMISSION],
    connectedAt: '2026-10-01T10:00:00.000Z',
    connectedBy: null,
    expiresAt: '2026-11-30T10:00:00.000Z',
    lastVerifiedAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    tokenRefreshedAt: null,
    tokenRefreshAttemptedAt: null,
    tokenRefreshFailures: 0,
    updatedAt: '2026-10-01T10:00:00.000Z',
    ...overrides,
  };
}

function settledDay(date: string): AccountMetricSnapshot {
  return {
    id: `s-${date}`,
    organizationId: 'org-1',
    socialAccountId: 'acc-1',
    externalAccountId: IG_ID,
    metricDate: date,
    timeZone: SP,
    collectedAt: '2026-10-01T09:00:00.000Z',
    counts: { collectedAt: '2026-10-01T09:00:00.000Z', followersCount: 160, followsCount: 1, mediaCount: 1 },
    insights: null,
    apiVersion: 'v25.0',
    catalogVersion: INSIGHTS_CATALOG.version,
    extra: {},
    valuesHash: 'a'.repeat(64),
    settled: true,
    settledAt: '2026-10-01T09:00:00.000Z',
    createdAt: '2026-10-01T09:00:00.000Z',
    updatedAt: '2026-10-01T09:00:00.000Z',
  };
}

function deps(options: {
  now?: string;
  reader?: AccountInsightsReader;
  account?: SocialAccount | null;
  days?: AccountMetricSnapshot[];
  timeZone?: string | null;
  token?: () => Promise<SecretToken>;
}) {
  let clock = new Date(options.now ?? '2026-10-10T09:00:30.000Z').getTime();
  const recorded: { state: AccountRunState; snapshots: AccountSnapshotWrite[] }[] = [];
  const logs: Record<string, unknown>[] = [];
  const flagged: string[] = [];
  const released: string[] = [];
  const d: AccountMetricsDeps = {
    reader: options.reader ?? fakeReader(defaultScript).reader,
    claim: async () => [],
    loadTimeZone: async () => (options.timeZone === undefined ? SP : options.timeZone),
    loadAccount: async () => (options.account === undefined ? socialAccount() : options.account),
    loadToken: options.token ?? (async () => new SecretToken(TOKEN_VALUE)),
    loadDays: async () => options.days ?? [],
    record: async (_row, state, snapshots) => {
      recorded.push({ state, snapshots });
      return true;
    },
    release: async (row) => {
      released.push(row.id);
    },
    flagAccount: async (account) => {
      flagged.push(account.id);
    },
    log: (_event, entry) => logs.push(entry),
    now: () => {
      clock += 10;
      return new Date(clock);
    },
    random: () => 0.5,
  };
  return { d, recorded, logs, flagged, released };
}

describe('one run of an account', () => {
  it('normal day: counts → T-1 (observed now), settled insights → T-3, next run tomorrow 06:00', async () => {
    const days = [4, 5, 6, 7].map((back) => settledDay(addDays('2026-10-10', -back)));
    const { reader, calls } = fakeReader(defaultScript);
    const { d, recorded, logs } = deps({ reader, days });
    expect(await processClaimedAccountMetrics(collection({ lastRunDate: '2026-10-09' }), d)).toEqual({ result: 'collected' });
    expect(calls.map((c) => c.kind)).toEqual(['counts', 'insights', 'insights']);
    expect(calls[1].since).toBe('2026-10-07T03:00:00.000Z');
    const [{ state, snapshots }] = recorded;
    expect(state).toMatchObject({ status: 'active', lastRunDate: '2026-10-10', runDate: '2026-10-10', runAttempts: 0, nextDueAt: '2026-10-11T09:00:00.000Z', lastErrorCode: null });
    expect(snapshots.map((s) => s.metricDate)).toEqual(['2026-10-07', '2026-10-09']);
    const t1 = snapshots.find((s) => s.metricDate === '2026-10-09')!;
    expect(t1).toMatchObject({ timeZone: SP, insights: null, counts: { followersCount: 161, followsCount: 269, mediaCount: 6 }, apiVersion: 'v25.0', catalogVersion: INSIGHTS_CATALOG.version });
    const t3 = snapshots.find((s) => s.metricDate === '2026-10-07')!;
    expect(t3.counts).toBeNull();
    expect(t3.insights).toMatchObject({ since: '2026-10-07T03:00:00.000Z', until: '2026-10-08T03:00:00.000Z', values: { reach: 0, saves: null } });
    expect(t3.extra).toEqual({ follows_semantics: 'unverified' });
    expect(t3.valuesHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify({ logs, recorded })).not.toContain(TOKEN_VALUE);
  });

  it('dedupe: a settled day is never read again; counts already stored are not read again', async () => {
    const days = [3, 4, 5, 6, 7].map((back) => settledDay(addDays('2026-10-10', -back)));
    days.push({ ...settledDay('2026-10-09'), settled: false, settledAt: null });
    const { reader, calls } = fakeReader(defaultScript);
    const { d, recorded } = deps({ reader, days });
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'collected' });
    expect(calls).toEqual([]);
    expect(recorded[0].snapshots).toEqual([]);
    expect(recorded[0].state.lastRunDate).toBe('2026-10-10');
  });

  it('before 06:00 local: waits, no platform call', async () => {
    const { reader, calls } = fakeReader(defaultScript);
    const { d, recorded } = deps({ reader, now: '2026-10-10T08:00:00.000Z' });
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'waiting' });
    expect(calls).toEqual([]);
    expect(recorded[0].state.nextDueAt).toBe('2026-10-10T09:00:00.000Z');
  });

  it('uses the organization zone (Sydney) for the day, not the server zone; an unknown zone falls back to São Paulo', async () => {
    const { reader, calls } = fakeReader(defaultScript);
    const { d, recorded } = deps({ reader, timeZone: SYD, now: '2026-10-10T20:00:00.000Z' }); // 07:00 AEDT on 11/10
    await processClaimedAccountMetrics(collection(), d);
    expect(recorded[0].state.runDate).toBe('2026-10-11');
    expect(calls.find((c) => c.kind === 'insights')!.since).toBe(dayWindow('2026-10-04', SYD).since.toISOString());
    expect(recorded[0].snapshots.every((s) => s.timeZone === SYD)).toBe(true);

    const fallback = deps({ timeZone: 'Not/AZone' });
    await processClaimedAccountMetrics(collection(), fallback.d);
    expect(fallback.recorded[0].snapshots[0].timeZone).toBe(SP);
  });

  it('a temporary failure after the counts keeps the counts and retries the same day (+15 min)', async () => {
    const days = [4, 5, 6, 7].map((back) => settledDay(addDays('2026-10-10', -back)));
    const { reader } = fakeReader(() => new InsightsReadError('temporary', { status: 500, code: 2 }));
    const { d, recorded } = deps({ reader, days });
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'retry_scheduled', category: 'temporary' });
    const [{ state, snapshots }] = recorded;
    expect(snapshots.map((s) => [s.metricDate, s.counts !== null, s.insights !== null])).toEqual([['2026-10-09', true, false]]);
    expect(state).toMatchObject({ status: 'active', runDate: '2026-10-10', runAttempts: 1, lastRunDate: null, lastErrorCode: 'temporary', lastPlatformStatus: 500, lastPlatformCode: 2 });
    expect(Date.parse(state.nextDueAt!) - Date.parse('2026-10-10T09:00:30.000Z')).toBeGreaterThanOrEqual(15 * MINUTE);
    expect(Date.parse(state.nextDueAt!) - Date.parse('2026-10-10T09:00:30.000Z')).toBeLessThan(16 * MINUTE);
  });

  it('the third temporary failure ends only that run: tomorrow 06:00, counters of the day kept', async () => {
    const { reader } = fakeReader(() => new InsightsReadError('unknown', { status: 400, code: 1234 }));
    const { d, recorded } = deps({ reader });
    const outcome = await processClaimedAccountMetrics(collection({ runDate: '2026-10-10', runAttempts: 2 }), d);
    expect(outcome).toEqual({ result: 'run_ended', category: 'unknown' });
    expect(recorded[0].state).toMatchObject({ status: 'active', lastRunDate: '2026-10-10', runAttempts: 3, nextDueAt: '2026-10-11T09:00:00.000Z' });
  });

  it('a new day resets the counters of the previous one', async () => {
    const { reader } = fakeReader(() => new InsightsReadError('temporary', { status: 500 }));
    const { d, recorded } = deps({ reader });
    await processClaimedAccountMetrics(collection({ runDate: '2026-10-09', runAttempts: 2, runDeferrals: 3 }), d);
    expect(recorded[0].state).toMatchObject({ runDate: '2026-10-10', runAttempts: 1, runDeferrals: 0 });
  });

  it('rate limit (80002 with Meta\'s header): put off by the announced wait, no attempt counted', async () => {
    const { reader } = fakeReader(() => new InsightsReadError(classifyInsightsError({ status: 400, code: 80002 }), { status: 400, code: 80002, retryAfterMs: 20 * MINUTE }));
    const { d, recorded, logs } = deps({ reader });
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'retry_scheduled', category: 'rate_limited' });
    const { state } = recorded[0];
    expect(state).toMatchObject({ runAttempts: 0, runDeferrals: 1, lastErrorCode: 'rate_limited', lastPlatformCode: 80002 });
    expect(Date.parse(state.nextDueAt!) - Date.parse('2026-10-10T09:00:30.000Z')).toBeGreaterThanOrEqual(20 * MINUTE);
    expect(logs[0]).toMatchObject({ retryAfterMs: 20 * MINUTE, platformCode: 80002 });
  });

  it('invalid token → paused (account flagged), the counts already read are kept', async () => {
    const { reader } = fakeReader(() => new InsightsReadError('token_invalid', { status: 400, code: 190 }));
    const { d, recorded, flagged } = deps({ reader });
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'paused', category: 'token_invalid' });
    expect(recorded[0].state).toMatchObject({ status: 'paused', pauseReason: 'token_invalid', nextDueAt: null });
    expect(recorded[0].snapshots.map((s) => s.metricDate)).toEqual(['2026-10-09']);
    expect(flagged).toEqual(['acc-1']);
  });

  it('missing permission, disconnected or expired account → paused without any call', async () => {
    for (const [account, reason] of [
      [socialAccount({ permissions: ['instagram_business_basic'] }), 'missing_permission'],
      [socialAccount({ status: 'disconnected' }), 'account_disconnected'],
      [socialAccount({ expiresAt: '2026-10-01T00:00:00.000Z' }), 'token_invalid'],
      [null, 'account_disconnected'],
    ] as const) {
      const { reader, calls } = fakeReader(defaultScript);
      const { d, recorded, flagged } = deps({ reader, account });
      expect((await processClaimedAccountMetrics(collection(), d)).result).toBe('paused');
      expect(calls).toEqual([]);
      expect(flagged).toEqual([]);
      expect(recorded[0].state).toMatchObject({ status: 'paused', pauseReason: reason });
    }
  });

  it('a token that cannot be decrypted pauses and flags the account', async () => {
    const { d, recorded, flagged } = deps({ token: async () => Promise.reject(new Error('bad key')) });
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'paused', category: 'token_invalid' });
    expect(flagged).toEqual(['acc-1']);
    expect(recorded[0].state.pauseReason).toBe('token_invalid');
  });

  it('a paused row (resumed only by the claim after a reconnection) is released untouched', async () => {
    const { d, recorded, released } = deps({});
    expect(await processClaimedAccountMetrics(collection({ status: 'paused', pauseReason: 'token_invalid', pausedAt: '2026-10-09T00:00:00.000Z' }), d)).toEqual({ result: 'released' });
    expect(recorded).toEqual([]);
    expect(released).toEqual(['amc-1']);
  });

  it('our own failure (database) releases the row', async () => {
    const { d, released } = deps({});
    d.loadDays = async () => Promise.reject(new Error('db down'));
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'error' });
    expect(released).toEqual(['amc-1']);
  });

  it('a lost lock writes nothing', async () => {
    const { d } = deps({});
    d.record = async () => false;
    expect(await processClaimedAccountMetrics(collection(), d)).toEqual({ result: 'lock_lost' });
  });

  it('buildWrites keeps the zone and first write time of an existing row and hashes the merged values', () => {
    const existing = { ...settledDay('2026-10-07'), settled: false, settledAt: null, timeZone: NY, collectedAt: '2026-10-08T11:00:00.000Z' };
    const insights = { collectedAt: 'now', since: 'a', until: 'b', values: { reach: 1 } as never, breakdowns: {}, unavailable: {} };
    const [write] = buildWrites(new Map([['2026-10-07', { insights }]]), new Map([['2026-10-07', existing]]), SP, new Date('2026-10-10T09:00:00.000Z'));
    expect(write).toMatchObject({ timeZone: NY, collectedAt: '2026-10-08T11:00:00.000Z', counts: null });
    expect(write.valuesHash).toBe(accountValuesHash(existing.counts, insights));
  });
});

describe('the account phase of a tick', () => {
  it('within its budget; the rest is given back untouched', async () => {
    const rows = [collection({ id: 'a' }), collection({ id: 'b' }), collection({ id: 'c' })];
    const { d, released } = deps({});
    d.claim = async () => rows;
    let ticks = 0;
    const start = Date.parse('2026-10-10T09:00:30.000Z');
    d.now = () => new Date(start + (ticks++ > 12 ? ACCOUNT_METRICS_POLICY.timeBudgetMs + 1 : 0));
    const summary = await runAccountMetricsPhase(d, { concurrency: 1, timeBudgetMs: ACCOUNT_METRICS_POLICY.timeBudgetMs });
    expect(summary.claimed).toBe(3);
    expect(summary.collected + summary.released).toBe(3);
    expect(summary.released).toBeGreaterThan(0);
    expect(released.length).toBe(summary.released);
  });

  it('the Instagram adapter can read account insights; a fake without them cannot', () => {
    expect(accountReaderOf(new InstagramAdapter({ appId: '1', appSecret: new SecretToken('s') }))).not.toBeNull();
    expect(accountReaderOf({ mediaInsights: () => [] })).toBeNull();
  });

  it('the settings line: active with the last collection, or paused', () => {
    expect(accountMetricsStatusView(null)).toBeNull();
    expect(accountMetricsStatusView(collection({ lastCollectedAt: '2026-10-10T09:00:00.000Z' }))).toEqual({ state: 'active', lastCollectedAt: '2026-10-10T09:00:00.000Z', pauseReason: null });
    expect(accountMetricsStatusView(collection({ status: 'paused', pauseReason: 'missing_permission', pausedAt: 'x' }))).toMatchObject({ state: 'paused', pauseReason: 'missing_permission' });
  });
});

it('every error category has a decision', () => {
  const categories: InsightsErrorCategory[] = ['missing_permission', 'token_invalid', 'insufficient_audience', 'media_unavailable', 'metric_unsupported', 'rate_limited', 'temporary', 'unknown'];
  for (const category of categories) expect(decideAccountFailure({ category, counters: { attempts: 0, deferrals: 0 }, now: new Date() }).action).toMatch(/retry|end_run|pause/);
});
