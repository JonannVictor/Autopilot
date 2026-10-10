// LIVE — Etapa 4.3: the daily account metrics of the REAL Hineni Instagram
// account, read through the real adapter and the real collector. STRICTLY READ
// ONLY: nothing is written to the database (the collector runs over an
// in-memory store), nothing is published, no token is refreshed or stored, the
// OAuth is not touched. Off by default; runs only with
// TEST_INSTAGRAM_ACCOUNT_METRICS=1.
//
//   TEST_INSTAGRAM_ACCOUNT_METRICS=1 TEST_INSTAGRAM_ACCOUNT_METRICS_ORG=<organization id> \
//     npx vitest run --config vitest.live.config.mts tests/live/instagram-account-metrics.live.test.ts
//
// Needs (in .env.local, never committed): META_INSTAGRAM_APP_ID,
// META_INSTAGRAM_APP_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY (the key that
// encrypted the stored token), NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY.
//
// What it checks (and prints, without secrets):
//  1. GET /me: the token belongs to the stored account; the three counts;
//  2. a ONE-day window and ONE combined request of the confirmed total_value
//     metrics (one call, a number for each);
//  3. follows_and_unfollows with the follow_type breakdown (raw keys);
//  4. the Meta day probe: the same day with its window in BRT, UTC and PT —
//     equal everywhere → Meta rounds to its own day; different → it honors
//     the exact since/until (the organization's day is what is stored);
//  5. D-1, D-2 and D-3 (informative: D-1/D-2 may still change);
//  6. informative coherence: the change of followers since the 4.1 spike
//     (161 on 2026-10-05) vs the sum of FOLLOWER − NON_FOLLOWER since then;
//  7. the real collector (one run, in-memory store): what it would write;
//  8. drift against the catalog; nothing of the organization changed.

import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { processClaimedAccountMetrics, type AccountInsightsReader, type AccountMetricsDeps } from '@/lib/insights/account-collector';
import { addDays, dayWindow, localDateOf } from '@/lib/insights/account-policy';
import type { AccountMetricsCollection, AccountRunState, AccountSnapshotWrite } from '@/lib/insights/account-types';
import { ACCOUNT_FOLLOWS_BREAKDOWN, accountTotalMetrics, INSIGHTS_CATALOG, INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { InsightsReadError, type InsightValue } from '@/lib/publishing/adapters/instagram-insights';
import { decryptToken } from '@/lib/publishing/crypto';
import { getSocialAccount, loadToken } from '@/lib/publishing/repository';
import { getInstagramAdapter, getPublishingKeys } from '@/lib/publishing/server';
import type { SecretToken } from '@/lib/publishing/types';
import { getOrganizationSettings } from '@/lib/settings/repository';
import type { Database } from '@/types/database';

const org = (process.env.TEST_INSTAGRAM_ACCOUNT_METRICS_ORG ?? '').trim();
const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const enabled =
  process.env.TEST_INSTAGRAM_ACCOUNT_METRICS === '1' &&
  /^[0-9a-f-]{36}$/i.test(org) &&
  Boolean(secretKey && supabaseUrl) &&
  Boolean(process.env.META_INSTAGRAM_APP_ID && process.env.META_INSTAGRAM_APP_SECRET && process.env.SOCIAL_TOKEN_ENCRYPTION_KEY);

/** The 4.1 spike's observation (catalog: "confirmed with 161 followers"), the only older follower count we have. */
const SPIKE = { date: '2026-10-05', followers: 161 };
const ZONES = { BRT: 'America/Sao_Paulo', UTC: 'UTC', PT: 'America/Los_Angeles' } as const;

describe.skipIf(!enabled)('LIVE: daily account metrics of the real account (read only)', () => {
  it('reads /me, one day of insights, the breakdown and the day probe; the collector runs in memory', async () => {
    const admin = createClient<Database>(supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const adapter = getInstagramAdapter()!;
    const keys = getPublishingKeys()!;
    expect(adapter && keys).toBeTruthy();

    // Every platform call goes through this counter (no other path to Meta here).
    const calls: string[] = [];
    const reader: AccountInsightsReader = {
      accountInsights: (token, id, metrics, range, options) => {
        calls.push(`GET /${id}/insights metric=${metrics.join(',')}${options?.breakdown ? ` breakdown=${options.breakdown}` : ''} since=${range.since.toISOString()} until=${range.until.toISOString()}`);
        return adapter.accountInsights(token, id, metrics, range, options);
      },
      accountCounts: (token) => {
        calls.push('GET /me?fields=followers_count,follows_count,media_count');
        return adapter.accountCounts(token);
      },
    };

    // The stored connection: read only (token decrypted in memory, never written or copied).
    const account = (await getSocialAccount(admin, org, 'instagram'))!;
    expect(account).toMatchObject({ status: 'connected' });
    expect(account.permissions).toContain(INSIGHTS_PERMISSION);
    const owner = { socialAccountId: account.id, organizationId: org };
    const token: SecretToken = decryptToken((await loadToken(admin, owner))!, owner, keys);
    const zone = (await getOrganizationSettings(admin, org)).timeZone;
    const before = {
      account: account.updatedAt,
      collection: (await admin.from('account_metric_collections').select('updated_at, next_due_at, last_run_date').eq('social_account_id', account.id).maybeSingle()).data,
      snapshots: (await admin.from('account_metric_snapshots').select('*', { count: 'exact', head: true }).eq('organization_id', org)).count,
    };

    // 1. /me
    calls.push('GET /me?fields=user_id,username,account_type');
    expect((await adapter.verify(token)).externalAccountId).toBe(account.externalAccountId);
    const counts = await reader.accountCounts(token);
    expect(counts.followersCount).toEqual(expect.any(Number));

    const today = localDateOf(new Date(), zone);
    const id = account.externalAccountId;
    const totals = accountTotalMetrics();
    const read = async (date: string, tz: string, metrics: readonly string[] = totals, breakdown?: string) => {
      const window = dayWindow(date, tz);
      try {
        return { ok: true as const, window, answer: await reader.accountInsights(token, id, metrics, window, breakdown ? { breakdown } : {}) };
      } catch (error) {
        if (!(error instanceof InsightsReadError)) throw error;
        return { ok: false as const, window, category: error.category, detail: error.detail, message: error.platformMessage };
      }
    };
    const numbers = (answer: InsightValue[]) => Object.fromEntries(answer.map((item) => [item.name, item.value]));

    // 2. One day, one combined request.
    const before3 = calls.length;
    const d3 = await read(addDays(today, -3), zone);
    expect(calls.length - before3).toBe(1);
    expect(d3.ok).toBe(true);
    const d3Values = d3.ok ? numbers(d3.answer) : {};
    for (const metric of totals) expect(d3Values[metric], `${metric} has a number`).toEqual(expect.any(Number));

    // 3. follows_and_unfollows + breakdown.
    const follows = await read(addDays(today, -3), zone, [ACCOUNT_FOLLOWS_BREAKDOWN.metric], ACCOUNT_FOLLOWS_BREAKDOWN.breakdown);
    expect(follows.ok).toBe(true);
    const followsEntry = follows.ok ? follows.answer.find((item) => item.name === ACCOUNT_FOLLOWS_BREAKDOWN.metric) : undefined;

    // 4. The Meta day probe: D-1…D-4 in BRT / UTC / PT.
    const probe: Record<string, Record<string, unknown>> = {};
    let differs = 0;
    for (const back of [1, 2, 3, 4]) {
      const date = addDays(today, -back);
      const byZone: Record<string, unknown> = {};
      for (const [label, tz] of Object.entries(ZONES)) {
        const result = await read(date, tz, ['reach', 'views', 'accounts_engaged']);
        byZone[label] = result.ok ? { since: result.window.since.toISOString(), values: numbers(result.answer) } : { error: result.category };
      }
      const texts = Object.values(byZone).map((entry) => JSON.stringify((entry as { values?: unknown }).values ?? entry));
      if (new Set(texts).size > 1) differs++;
      probe[date] = byZone;
    }

    // 5. D-1, D-2, D-3 (all totals, organization zone).
    const recent: Record<string, unknown> = {};
    for (const back of [1, 2, 3]) {
      const result = await read(addDays(today, -back), zone);
      recent[addDays(today, -back)] = result.ok ? numbers(result.answer) : { error: result.category };
    }

    // 6. Informative coherence since the 4.1 spike.
    let net = 0;
    let breakdownDays = 0;
    for (let date = SPIKE.date; date < today; date = addDays(date, 1)) {
      const result = await read(date, zone, [ACCOUNT_FOLLOWS_BREAKDOWN.metric], ACCOUNT_FOLLOWS_BREAKDOWN.breakdown);
      const keys = result.ok ? result.answer.find((item) => item.name === ACCOUNT_FOLLOWS_BREAKDOWN.metric)?.breakdown : null;
      if (!keys) continue;
      breakdownDays++;
      net += (keys[ACCOUNT_FOLLOWS_BREAKDOWN.keys.follows] ?? 0) - (keys[ACCOUNT_FOLLOWS_BREAKDOWN.keys.unfollows] ?? 0);
    }

    // 7. The real collector over an in-memory store (nothing reaches the database).
    const written: { state: AccountRunState; snapshots: AccountSnapshotWrite[] }[] = [];
    const logs: Record<string, unknown>[] = [];
    const row: AccountMetricsCollection = {
      id: 'live-in-memory', organizationId: org, socialAccountId: account.id, platform: 'instagram', externalAccountId: id,
      status: 'active', pauseReason: null, pausedAt: null, nextDueAt: new Date().toISOString(), runDate: null, runAttempts: 0, runDeferrals: 0,
      lastRunDate: null, lastCollectedAt: null, lastAttemptAt: null, lastErrorCode: null, lastPlatformStatus: null, lastPlatformCode: null,
      lastPlatformSubcode: null, lockedAt: new Date().toISOString(), lockToken: 'in-memory', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const deps: AccountMetricsDeps = {
      reader,
      claim: async () => [row],
      loadTimeZone: async () => zone,
      loadAccount: async () => account,
      loadToken: async () => token,
      loadDays: async () => [],
      record: async (_row, state, snapshots) => {
        written.push({ state, snapshots });
        return true;
      },
      release: async () => undefined,
      flagAccount: async () => {
        throw new Error('the live test never flags the account');
      },
      log: (_event, entry) => logs.push(entry),
      now: () => new Date(),
      random: Math.random,
    };
    const callsBefore = calls.length;
    const outcome = await processClaimedAccountMetrics(row, deps);
    const collectorCalls = calls.length - callsBefore;
    if (outcome.result !== 'collected') console.info('[live account metrics] outcome', JSON.stringify({ outcome, logs }));
    // Before 06:00 local the collector only waits (no call): that is also correct.
    expect(['collected', 'waiting']).toContain(outcome.result);
    const [{ state, snapshots }] = written;
    if (outcome.result === 'collected') {
      expect(collectorCalls).toBe(11);
      expect(snapshots.map((s) => s.metricDate)).toEqual([-7, -6, -5, -4, -3, -1].map((back) => addDays(today, back)));
      for (const snapshot of snapshots) {
        expect(snapshot).toMatchObject({ timeZone: zone, apiVersion: 'v25.0', catalogVersion: INSIGHTS_CATALOG.version });
        expect(snapshot.valuesHash).toMatch(/^[0-9a-f]{64}$/);
        if (snapshot.insights) {
          expect(snapshot.insights.breakdowns[ACCOUNT_FOLLOWS_BREAKDOWN.metric]).toBeDefined();
          if (ACCOUNT_FOLLOWS_BREAKDOWN.semantics !== 'confirmed') expect([snapshot.insights.values.follows, snapshot.insights.values.unfollows]).toEqual([null, null]);
        }
      }
    }

    // 8. Drift against the catalog; secrets; nothing changed in the database.
    const drift = totals.filter((metric) => typeof d3Values[metric] !== 'number');
    expect(drift).toEqual([]);
    const report = {
      apiVersion: INSIGHTS_CATALOG.apiVersion,
      catalogVersion: INSIGHTS_CATALOG.version,
      zone,
      today,
      counts,
      oneDayCombined: { date: addDays(today, -3), window: { since: d3.window.since.toISOString(), until: d3.window.until.toISOString() }, values: d3Values },
      followsAndUnfollows: followsEntry ?? (follows.ok ? 'not returned' : { error: follows.category }),
      dayProbe: { daysWithDifferentValues: differs, days: probe },
      recent,
      coherence: {
        followersAtSpike: SPIKE.followers,
        followersNow: counts.followersCount,
        delta: counts.followersCount === null ? null : counts.followersCount - SPIKE.followers,
        sumFollowerMinusNonFollower: net,
        breakdownDays,
        semantics: ACCOUNT_FOLLOWS_BREAKDOWN.semantics,
      },
      collector: { outcome, calls: collectorCalls, state, days: snapshots.map((s) => ({ date: s.metricDate, counts: s.counts, insights: s.insights?.values ?? null, breakdowns: s.insights?.breakdowns ?? null, unavailable: s.insights?.unavailable ?? null })) },
      drift,
      calls: calls.length,
    };
    const text = JSON.stringify({ report, logs });
    expect(text).not.toMatch(/IGAA|access_token|https?:/);
    expect(text).not.toContain(token.reveal());
    console.info('[live account metrics] report', JSON.stringify(report, null, 2));

    expect((await getSocialAccount(admin, org, 'instagram'))!.updatedAt).toBe(before.account);
    expect((await admin.from('account_metric_collections').select('updated_at, next_due_at, last_run_date').eq('social_account_id', account.id).maybeSingle()).data).toEqual(before.collection);
    expect((await admin.from('account_metric_snapshots').select('*', { count: 'exact', head: true }).eq('organization_id', org)).count).toBe(before.snapshots);
  });
});
