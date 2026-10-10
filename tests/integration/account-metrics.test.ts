// Account metrics collection (Etapa 4.3) against the real Supabase project
// (migration 0026): a connection → its account_metric_collections row (first
// run at the next 06:00 local); the worker's atomic claim and lock token; one
// run → counts of T-1 + settled insights of T-7…T-3 (null kept apart from 0,
// raw breakdown, zone, versions, hash); fill-once enforced by the database (no
// second write, no write after settled, no delete, no user write); same day
// again → nothing; temporary retry; rate limit (80002); invalid token pauses
// and a reconnection resumes; missing permission pauses without a call; two
// workers → one collection; organizations isolated; the scheduler tick runs
// the phase; /settings shows the one status line (active / paused).
//
// The platform is a FAKE reader (no call to Meta, ever) and the token key is a
// throwaway one. Every run is restricted to the test organization. Rows are
// fill-once (nobody deletes them), so each scenario starts from a fresh
// organization A (the test user owns one at a time; the old one cascades).
// The organization's zone is chosen so that it is between 07:00 and 21:00
// there now (the worker uses the real clock and runs from 06:00 local).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccountMetricsDeps } from '@/lib/insights/server';
import { runAccountMetricsPhase, type AccountInsightsReader } from '@/lib/insights/account-collector';
import { addDays, localDateOf, runAtOf } from '@/lib/insights/account-policy';
import { claimDueAccountMetrics, getAccountMetricsCollection, listAccountSnapshots, recordAccountMetricRun } from '@/lib/insights/account-repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { INSIGHTS_CATALOG, INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { classifyInsightsError, InsightsReadError, type InsightValue } from '@/lib/publishing/adapters/instagram-insights';
import { encryptToken } from '@/lib/publishing/crypto';
import { getSocialAccount, saveConnectedAccount, saveToken } from '@/lib/publishing/repository';
import { createPublishingDeps } from '@/lib/publishing/server';
import { publicationFormatFor } from '@/lib/publishing/validation';
import { SecretToken, type PublishingAdapter, type SocialAccount } from '@/lib/publishing/types';
import { createSchedulerDeps } from '@/lib/scheduler/server';
import { runSchedulerTick } from '@/lib/scheduler/worker';
import { updateTimeZone } from '@/lib/settings/repository';
import { appConfigured, appFetch, CookieJar, deleteOwnedOrganizations, env, signIn, submitForm } from './helpers';
import { backend, configured, PLAINTEXT_TOKEN, TEST_KEYS, type Client, type SignedIn } from './publishing-fixtures';

const PERMISSIONS = ['instagram_business_basic', 'instagram_business_content_publish', INSIGHTS_PERMISSION];
const ZONES = ['America/Sao_Paulo', 'Europe/London', 'Asia/Tokyo', 'America/Los_Angeles', 'Pacific/Auckland', 'Asia/Kolkata'];

/** A zone where it is between 07:00 and 21:00 now (the run is due from 06:00; the day does not change during the test). */
function daytimeZone(): string {
  const now = new Date();
  return ZONES.find((zone) => {
    const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(now));
    return hour >= 7 && hour <= 21;
  })!;
}

let accountCounter = 0;

describe.skipIf(!configured)('Supabase: account metrics', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  let account: SocialAccount;
  let zone: string;
  let today: string;

  /** A fake platform: `script` answers each insights call (default: every metric = its index, `saves` missing; follows breakdown 3/1). */
  function reader(script?: (metrics: readonly string[], breakdown?: string) => Promise<InsightValue[]>) {
    const calls: string[] = [];
    const fake: AccountInsightsReader = {
      accountInsights: async (_token, _id, metrics, range, options) => {
        calls.push(`${options?.breakdown ? 'breakdown' : 'insights'}:${range.since.toISOString()}`);
        if (script) return script(metrics, options?.breakdown);
        if (options?.breakdown) return [{ name: 'follows_and_unfollows', period: 'day', value: null, breakdown: { FOLLOWER: 3, NON_FOLLOWER: 1 } }];
        return metrics.filter((m) => m !== 'saves').map((m, i) => ({ name: m, period: 'day', value: i, breakdown: null }));
      },
      accountCounts: async () => {
        calls.push('counts');
        return { followersCount: 161, followsCount: 269, mediaCount: 6 };
      },
    };
    return { fake, calls };
  }

  const deps = (fake: AccountInsightsReader, org: Organization = orgA) => createAccountMetricsDeps(admin, fake, TEST_KEYS, { organizationId: org.id });
  const collection = () => getAccountMetricsCollection(admin, orgA.id, account.id);
  const days = (org: Organization = orgA, socialAccountId = account.id) =>
    listAccountSnapshots(admin, { organizationId: org.id, socialAccountId, from: addDays(today, -30), to: today });

  async function connect(org: Organization, ownerId: string, permissions = PERMISSIONS, externalAccountId?: string) {
    const connected = await saveConnectedAccount(admin, {
      organizationId: org.id,
      platform: 'instagram',
      profile: { externalAccountId: externalAccountId ?? `1784150000${Date.now() % 100000}${++accountCounter}`, accountName: 'teste.metricas', accountType: 'BUSINESS' },
      permissions,
      expiresAt: new Date(Date.now() + 50 * 86_400_000),
      connectedBy: ownerId,
    });
    const owner = { socialAccountId: connected.id, organizationId: org.id };
    await saveToken(admin, owner, encryptToken(new SecretToken(PLAINTEXT_TOKEN), owner, TEST_KEYS), { issuedAt: new Date(), expiresAt: connected.expiresAt ? new Date(connected.expiresAt) : null });
    return connected;
  }

  /** A fresh organization A with a connected account whose collection is due now. */
  async function fresh(permissions = PERMISSIONS) {
    await deleteOwnedOrganizations(a.client, a.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Account Metrics', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    await updateTimeZone(a.client, orgA.id, zone);
    account = await connect(orgA, a.user.id, permissions);
    await makeDue();
  }

  async function makeDue(extra: Record<string, unknown> = {}) {
    const { error } = await admin
      .from('account_metric_collections')
      .update({ next_due_at: new Date(Date.now() - 1000).toISOString(), ...extra })
      .eq('organization_id', orgA.id);
    expect(error).toBeNull();
  }

  beforeAll(async () => {
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    zone = daytimeZone();
    today = localDateOf(new Date(), zone);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgB = await createOrganization(b.client, { name: 'Org B Account Metrics', segment: 'S', city: 'C', description: 'D' });
  });

  afterAll(async () => {
    const ids = [orgA?.id, orgB?.id].filter(Boolean) as string[];
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
    if (admin && ids.length > 0) {
      for (const table of ['account_metric_collections', 'account_metric_snapshots', 'social_accounts'] as const) {
        const { count } = await admin.from(table).select('*', { count: 'exact', head: true }).in('organization_id', ids);
        expect(count).toBe(0);
      }
    }
  });

  it('a connection starts its collection at the next 06:00 local; members read it, others do not, nobody else writes', async () => {
    await deleteOwnedOrganizations(a.client, a.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Account Metrics', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    await updateTimeZone(a.client, orgA.id, zone);
    account = await connect(orgA, a.user.id);
    const row = (await collection())!;
    expect(row).toMatchObject({ socialAccountId: account.id, externalAccountId: account.externalAccountId, status: 'active', lastRunDate: null, lockToken: null });
    // 07:00–21:00 local now → tomorrow 06:00 local (the database clock may run a few seconds apart).
    expect(Date.parse(row.nextDueAt!)).toBe(runAtOf(addDays(today, 1), zone).getTime());

    expect((await getAccountMetricsCollection(a.client, orgA.id, account.id))?.id).toBe(row.id);
    expect(await getAccountMetricsCollection(b.client, orgA.id, account.id)).toBeNull();
    const forged = await a.client.from('account_metric_collections').update({ status: 'paused' }).eq('id', row.id).select('id');
    expect(forged.data ?? []).toEqual([]);

    // Not due: nothing claimed.
    const { fake, calls } = reader();
    expect((await runAccountMetricsPhase(deps(fake))).claimed).toBe(0);
    expect(calls).toEqual([]);
  });

  it('first run: counts → T-1, settled insights of T-7…T-3 (null ≠ 0, breakdown, zone, versions, hash); next run tomorrow 06:00', async () => {
    await fresh();
    const { fake, calls } = reader();
    expect(await runAccountMetricsPhase(deps(fake))).toMatchObject({ claimed: 1, collected: 1 });
    // /me + 5 days × (totals + breakdown)
    expect(calls).toHaveLength(11);
    expect(calls[0]).toBe('counts');

    const rows = await days();
    expect(rows.map((r) => r.metricDate)).toEqual([-7, -6, -5, -4, -3, -1].map((back) => addDays(today, back)));
    const t1 = rows.at(-1)!;
    expect(t1).toMatchObject({ settled: false, insights: null, timeZone: zone, counts: { followersCount: 161, followsCount: 269, mediaCount: 6 } });
    const t3 = rows.find((r) => r.metricDate === addDays(today, -3))!;
    expect(t3).toMatchObject({ settled: true, counts: null, timeZone: zone, apiVersion: 'v25.0', catalogVersion: INSIGHTS_CATALOG.version, extra: { follows_semantics: 'unverified' } });
    expect(t3.insights!.values.reach).toBe(0); // a real 0
    expect(t3.insights!.values.saves).toBeNull(); // not returned: null, not 0
    expect(t3.insights!.unavailable).toEqual({ saves: 'not_returned' });
    expect(t3.insights!.breakdowns).toEqual({ follows_and_unfollows: { follow_type: { FOLLOWER: 3, NON_FOLLOWER: 1 } } });
    expect(t3.insights!.values.follows).toBeNull();
    expect(t3.insights!.values.unfollows).toBeNull();
    expect(t3.valuesHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Date.parse(t3.insights!.until) - Date.parse(t3.insights!.since)).toBeGreaterThanOrEqual(23 * 3600_000);

    const after = (await collection())!;
    expect(after).toMatchObject({ status: 'active', lastRunDate: today, runAttempts: 0, lockToken: null, lastErrorCode: null });
    expect(Date.parse(after.nextDueAt!)).toBe(runAtOf(addDays(today, 1), zone).getTime());

    // Members read the rows; another organization does not.
    expect(await listAccountSnapshots(a.client, { organizationId: orgA.id, socialAccountId: account.id, from: addDays(today, -30), to: today })).toHaveLength(6);
    expect(await listAccountSnapshots(b.client, { organizationId: orgA.id, socialAccountId: account.id, from: addDays(today, -30), to: today })).toEqual([]);

    // The same day again: nothing to read, nothing duplicated.
    await makeDue();
    const again = reader();
    expect(await runAccountMetricsPhase(deps(again.fake))).toMatchObject({ claimed: 1, waiting: 1 });
    expect(again.calls).toEqual([]);
    expect(await days()).toHaveLength(6);

    // Even if today's run had not ended (last run yesterday), nothing is read twice: T-1 has its counts, T-7…T-3 are settled.
    await makeDue({ last_run_date: addDays(today, -1) });
    const next = reader();
    expect(await runAccountMetricsPhase(deps(next.fake))).toMatchObject({ claimed: 1, collected: 1 });
    expect(next.calls).toEqual([]);
    expect(await days()).toHaveLength(6);
  });

  it('fill-once is enforced by the database: no second write, no write after settled, no delete, no user write, no other account', async () => {
    await fresh();
    await runAccountMetricsPhase(deps(reader().fake));
    const rows = await days();
    const settled = rows.find((r) => r.settled)!;
    const counted = rows.find((r) => r.counts)!;

    const changeSettled = await admin.from('account_metric_snapshots').update({ reach: 999 }).eq('id', settled.id);
    expect(changeSettled.error?.code).toBe('23514');
    const recount = await admin.from('account_metric_snapshots').update({ followers_count: 1 }).eq('id', counted.id);
    expect(recount.error?.code).toBe('23514');
    // Insights without settling: refused.
    const unsettled = await admin
      .from('account_metric_snapshots')
      .update({ insights_collected_at: new Date().toISOString(), insights_since: new Date(Date.now() - 86_400_000).toISOString(), insights_until: new Date().toISOString(), reach: 1 })
      .eq('id', counted.id);
    expect(unsettled.error?.code).toBe('23514');
    const remove = await admin.from('account_metric_snapshots').delete().eq('id', settled.id);
    expect(remove.error).not.toBeNull();
    const forged = await a.client.from('account_metric_snapshots').insert({
      organization_id: orgA.id, social_account_id: account.id, external_account_id: account.externalAccountId, platform: 'instagram',
      metric_date: addDays(today, -20), timezone: zone, collected_at: new Date().toISOString(), api_version: 'v25.0', catalog_version: 'x', values_hash: 'a'.repeat(64),
    });
    expect(forged.error).not.toBeNull();
    // Another Instagram account id than the connection's: refused.
    const wrongAccount = await admin.from('account_metric_snapshots').insert({
      organization_id: orgA.id, social_account_id: account.id, external_account_id: '17841499999999999', platform: 'instagram',
      metric_date: addDays(today, -20), timezone: zone, collected_at: new Date().toISOString(), api_version: 'v25.0', catalog_version: 'x', values_hash: 'a'.repeat(64),
    });
    expect(wrongAccount.error?.code).toBe('23514');
    // Another organization's account: the composite key refuses it.
    const crossOrg = await admin.from('account_metric_snapshots').insert({
      organization_id: orgB.id, social_account_id: account.id, external_account_id: account.externalAccountId, platform: 'instagram',
      metric_date: addDays(today, -20), timezone: zone, collected_at: new Date().toISOString(), api_version: 'v25.0', catalog_version: 'x', values_hash: 'a'.repeat(64),
    });
    expect(crossOrg.error).not.toBeNull();
    // Text instead of a number in a breakdown: refused.
    const text = await admin.from('account_metric_snapshots').insert({
      organization_id: orgA.id, social_account_id: account.id, external_account_id: account.externalAccountId, platform: 'instagram',
      metric_date: addDays(today, -21), timezone: zone, collected_at: new Date().toISOString(), insights_collected_at: new Date().toISOString(),
      insights_since: new Date(Date.now() - 86_400_000).toISOString(), insights_until: new Date().toISOString(), settled: true, settled_at: new Date().toISOString(),
      breakdowns: { follows_and_unfollows: { follow_type: { FOLLOWER: '3' } } }, api_version: 'v25.0', catalog_version: 'x', values_hash: 'a'.repeat(64),
    });
    expect(text.error?.code).toBe('23514');

    // The record RPC never overwrites: a second write of a settled day and of known counts is skipped.
    await makeDue();
    const [claimed] = await claimDueAccountMetrics(admin, { limit: 1, staleAfterMs: 300_000, requiredPermission: INSIGHTS_PERMISSION, organizationId: orgA.id });
    const write = {
      metricDate: settled.metricDate, timeZone: zone, collectedAt: new Date().toISOString(), apiVersion: 'v25.0', catalogVersion: 'x', valuesHash: 'b'.repeat(64), extra: {},
      counts: { collectedAt: new Date().toISOString(), followersCount: 1, followsCount: 1, mediaCount: 1 },
      insights: { ...settled.insights!, values: { ...settled.insights!.values, reach: 999 } },
    };
    expect(await recordAccountMetricRun(admin, claimed, { ...claimed, nextDueAt: new Date().toISOString() }, [write, { ...write, metricDate: counted.metricDate, insights: null }])).toBe(true);
    const unchanged = await days();
    expect(unchanged.find((r) => r.id === settled.id)).toEqual(settled);
    expect(unchanged.find((r) => r.id === counted.id)).toEqual(counted);
  });

  it('temporary failure: the counts are kept, the same day is retried (+15 min), then the rest is collected', async () => {
    await fresh();
    let down = 1;
    const { fake, calls } = reader(async (metrics, breakdown) => {
      if (down-- > 0) throw new InsightsReadError('temporary', { status: 500, code: 2 });
      if (breakdown) return [{ name: 'follows_and_unfollows', period: 'day', value: null, breakdown: {} }];
      return metrics.map((m) => ({ name: m, period: 'day', value: 7, breakdown: null }));
    });
    const before = Date.now();
    expect(await runAccountMetricsPhase(deps(fake))).toMatchObject({ claimed: 1, retryScheduled: 1 });
    const waiting = (await collection())!;
    expect(waiting).toMatchObject({ status: 'active', runDate: today, runAttempts: 1, lastRunDate: null, lastErrorCode: 'temporary', lastPlatformStatus: 500, lastPlatformCode: 2 });
    const delay = Date.parse(waiting.nextDueAt!) - before;
    expect(delay).toBeGreaterThan(0.75 * 15 * 60_000);
    expect(delay).toBeLessThan(1.25 * 15 * 60_000 + 5000);
    expect((await days()).map((r) => [r.metricDate, r.counts !== null, r.settled])).toEqual([[addDays(today, -1), true, false]]);
    // Not before its time.
    expect((await runAccountMetricsPhase(deps(fake))).claimed).toBe(0);

    await makeDue();
    expect(await runAccountMetricsPhase(deps(fake))).toMatchObject({ claimed: 1, collected: 1 });
    expect(calls.filter((c) => c === 'counts')).toHaveLength(1); // counts never read twice
    expect((await days()).filter((r) => r.settled)).toHaveLength(5);
    expect((await collection())!).toMatchObject({ lastRunDate: today, runAttempts: 0, lastErrorCode: null });
  });

  it('rate limit (80002): put off by Meta\'s wait, not counted as an attempt', async () => {
    await fresh();
    const { fake } = reader(async () => {
      throw new InsightsReadError(classifyInsightsError({ status: 400, code: 80002 }), { status: 400, code: 80002, retryAfterMs: 20 * 60_000 });
    });
    const before = Date.now();
    expect(await runAccountMetricsPhase(deps(fake))).toMatchObject({ claimed: 1, retryScheduled: 1 });
    const row = (await collection())!;
    expect(row).toMatchObject({ runAttempts: 0, runDeferrals: 1, lastErrorCode: 'rate_limited', lastPlatformCode: 80002 });
    expect(Date.parse(row.nextDueAt!) - before).toBeGreaterThanOrEqual(20 * 60_000 - 5000);
  });

  it('invalid token → paused (account flagged, rows kept); a reconnection resumes it', async () => {
    await fresh();
    const bad = reader(async () => {
      throw new InsightsReadError('token_invalid', { status: 400, code: 190 });
    });
    expect(await runAccountMetricsPhase(deps(bad.fake))).toMatchObject({ claimed: 1, paused: 1 });
    expect((await collection())!).toMatchObject({ status: 'paused', pauseReason: 'token_invalid', nextDueAt: null, lockToken: null });
    expect((await getSocialAccount(admin, orgA.id))!).toMatchObject({ status: 'needs_reauth', lastErrorCode: 'token_expired' });
    expect((await days()).map((r) => r.metricDate)).toEqual([addDays(today, -1)]); // the counts read before the failure
    // Paused: nothing claimed until a reconnection.
    expect((await runAccountMetricsPhase(deps(bad.fake))).claimed).toBe(0);

    const reconnected = await saveConnectedAccount(admin, {
      organizationId: orgA.id, platform: 'instagram',
      profile: { externalAccountId: account.externalAccountId, accountName: account.accountName, accountType: 'BUSINESS' },
      permissions: PERMISSIONS, expiresAt: new Date(Date.now() + 50 * 86_400_000), connectedBy: a.user.id,
    });
    expect(reconnected.id).toBe(account.id);
    const good = reader();
    expect(await runAccountMetricsPhase(deps(good.fake))).toMatchObject({ claimed: 1, collected: 1 });
    expect(good.calls).not.toContain('counts'); // T-1 counts were already stored
    expect((await collection())!).toMatchObject({ status: 'active', pauseReason: null, lastRunDate: today });
  });

  it('missing insights permission → paused without any call; reconnecting with it resumes', async () => {
    await fresh(['instagram_business_basic', 'instagram_business_content_publish']);
    const { fake, calls } = reader();
    expect(await runAccountMetricsPhase(deps(fake))).toMatchObject({ claimed: 1, paused: 1 });
    expect(calls).toEqual([]);
    expect((await collection())!).toMatchObject({ status: 'paused', pauseReason: 'missing_permission' });
    expect((await getAccountMetricsCollection(a.client, orgA.id, account.id))!.status).toBe('paused');

    await connect(orgA, a.user.id, PERMISSIONS, account.externalAccountId);
    expect(await runAccountMetricsPhase(deps(fake))).toMatchObject({ claimed: 1, collected: 1 });
  });

  it('two workers at the same instant → one collection', async () => {
    await fresh();
    const { fake, calls } = reader(async (metrics, breakdown) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (breakdown) return [];
      return metrics.map((m) => ({ name: m, period: 'day', value: 1, breakdown: null }));
    });
    const [one, two] = await Promise.all([runAccountMetricsPhase(deps(fake)), runAccountMetricsPhase(deps(fake))]);
    expect(one.claimed + two.claimed).toBe(1);
    expect(one.collected + two.collected).toBe(1);
    expect(calls.filter((c) => c === 'counts')).toHaveLength(1);
    expect(await days()).toHaveLength(6);
  });

  it('organizations are isolated: a run of org B never touches org A', async () => {
    await fresh();
    const accountB = await connect(orgB, b.user.id);
    await admin.from('account_metric_collections').update({ next_due_at: new Date(Date.now() - 1000).toISOString() }).eq('organization_id', orgB.id);
    const { fake } = reader();
    expect(await runAccountMetricsPhase(deps(fake, orgB))).toMatchObject({ claimed: 1, collected: 1 });
    expect(await days()).toEqual([]);
    expect((await collection())!.lastRunDate).toBeNull();
    expect(await days(orgB, accountB.id)).toHaveLength(6);
    expect(await listAccountSnapshots(a.client, { organizationId: orgB.id, socialAccountId: accountB.id, from: addDays(today, -30), to: today })).toEqual([]);
  });

  it('the scheduler tick runs the account phase last', async () => {
    await fresh();
    const { fake, calls } = reader();
    const adapter = {
      platform: 'instagram',
      supports: publicationFormatFor,
      authorizeUrl: () => 'https://invalid.example',
      exchangeCode: async () => Promise.reject(new Error('not used')),
      publish: async () => Promise.reject(new Error('not used')),
      verify: async () => ({ externalAccountId: account.externalAccountId, accountName: account.accountName, accountType: 'BUSINESS' }),
      refresh: async () => Promise.reject(new Error('not used')),
      accountInsights: fake.accountInsights,
      accountCounts: fake.accountCounts,
    } satisfies PublishingAdapter & AccountInsightsReader;
    const scheduler = createSchedulerDeps(admin, createPublishingDeps(admin, adapter, TEST_KEYS), { organizationId: orgA.id });
    expect(scheduler.metrics).toBeNull(); // no mediaInsights on this fake
    expect(scheduler.accountMetrics).toBeTruthy();
    expect(await runSchedulerTick(scheduler)).toMatchObject({ claimed: 0, accountMetricsClaimed: 1, accountMetricsCollected: 1 });
    expect(calls).toHaveLength(11); // /me + 5 days × (totals + breakdown)
  });

  it.skipIf(!appConfigured)('/settings → Redes sociais shows "Métricas da conta: ativas · última coleta …" or "pausadas — reconecte"', async () => {
    await fresh();
    const jar = new CookieJar();
    await submitForm('/login', jar, { email: env.a.email, password: env.a.password });
    jar.set('autopilot_org', orgA.id);
    const line = async () => {
      const html = await (await appFetch('/settings', { jar })).text();
      const match = /id="instagram-account-metrics-state" data-account-metrics="(\w+)"[^>]*>([^<]*)</.exec(html);
      return match ? { state: match[1], text: match[2] } : null;
    };
    expect(await line()).toEqual({ state: 'active', text: 'Métricas da conta: ativas · primeira coleta às 06:00' });

    await runAccountMetricsPhase(deps(reader().fake));
    const active = (await line())!;
    expect(active.state).toBe('active');
    expect(active.text).toMatch(/^Métricas da conta: ativas · última coleta \d{2}\/\d{2}\/\d{4}/);

    await admin.from('account_metric_collections').update({ status: 'paused', pause_reason: 'token_invalid', paused_at: new Date().toISOString(), next_due_at: null }).eq('organization_id', orgA.id);
    expect(await line()).toEqual({ state: 'paused', text: 'Métricas da conta: pausadas — reconecte' });
  });
});
