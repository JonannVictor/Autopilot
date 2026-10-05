// Metrics collection (Etapa 4.2) against the real Supabase project (migration
// 0023): a publication becomes published → its publication_metrics row; the
// worker's atomic claim and lock token; a due checkpoint → one call → one
// append-only snapshot (null kept apart from 0, api/catalog versions, hash);
// no duplicate checkpoint; temporary retry; permanent failure; media that
// never answers costs a finite number of calls; an invalid token pauses (and
// a reconnection resumes); two workers → one collection; an expired story;
// backfill; a stale lock taken over; the scheduler tick runs the phase; the
// connection cannot switch to another Instagram account.
//
// The platform is a FAKE reader (no call to Meta, ever) and the token key is
// a throwaway one. Every run is restricted to the test organization. Times are
// moved by writing published_at / next_due_at (the worker uses the real clock).
//
// Roles: A owns org A; B owns org B (reads nothing of A).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMetricsDeps } from '@/lib/insights/server';
import { runMetricsPhase, type InsightsReader } from '@/lib/insights/collector';
import { metricsToRequest } from '@/lib/insights/policy';
import { backfillMetrics, claimDueMetrics, getPublicationMetrics, listMetricSnapshots, recordMetricCheckpoint } from '@/lib/insights/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { INSIGHTS_CATALOG, INSIGHTS_PERMISSION } from '@/lib/publishing/adapters/instagram-catalog';
import { InsightsReadError, type InsightsErrorCategory } from '@/lib/publishing/adapters/instagram-insights';
import { encryptToken } from '@/lib/publishing/crypto';
import { completePublication, getSocialAccount, reservePublication, saveConnectedAccount, saveToken } from '@/lib/publishing/repository';
import { createPublishingDeps } from '@/lib/publishing/server';
import { publicationFormatFor } from '@/lib/publishing/validation';
import { SecretToken, type Publication, type PublishingAdapter, type SocialAccount } from '@/lib/publishing/types';
import { createSchedulerDeps } from '@/lib/scheduler/server';
import { runSchedulerTick } from '@/lib/scheduler/worker';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import { activeStrategyInput } from './content-fixtures';
import { deleteOwnedOrganizations, env, signIn } from './helpers';
import { backend, configured, fixtures, PLAINTEXT_TOKEN, reserveError, TEST_KEYS, type Client, type SignedIn } from './publishing-fixtures';

const HOUR = 60 * 60 * 1000;
const PERMISSIONS = ['instagram_business_basic', 'instagram_business_content_publish', INSIGHTS_PERMISSION];

let mediaCounter = 0;

describe.skipIf(!configured)('Supabase: publication metrics', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  let account: SocialAccount;
  const strategies: Record<string, string> = {};
  const fx = fixtures(() => admin, strategies);

  /** A fake platform: `script` decides each answer (default: every metric = its index; `likes` missing). */
  function reader(script?: (mediaId: string, metrics: readonly string[]) => Promise<Record<string, number | null>>) {
    const calls: string[] = [];
    const fake: InsightsReader = {
      mediaInsights: async (_token, mediaId, metrics) => {
        calls.push(mediaId);
        const values = script ? await script(mediaId, metrics) : Object.fromEntries(metrics.filter((m) => m !== 'likes').map((m, i) => [m, i]));
        return Object.entries(values).map(([name, value]) => ({ name, period: 'lifetime', value, breakdown: null }));
      },
    };
    return { fake, calls };
  }

  const failure = (category: InsightsErrorCategory, detail = {}) => new InsightsReadError(category, detail);

  function metrics(fake: InsightsReader) {
    return createMetricsDeps(admin, fake, TEST_KEYS, { organizationId: orgA.id });
  }

  async function storeToken(target: SocialAccount) {
    const owner = { socialAccountId: target.id, organizationId: target.organizationId };
    await saveToken(admin, owner, encryptToken(new SecretToken(PLAINTEXT_TOKEN), owner, TEST_KEYS), { issuedAt: new Date(), expiresAt: target.expiresAt ? new Date(target.expiresAt) : null });
  }

  /** Approved content → reserved → published (like the Publishing Engine records it). */
  async function published(format: 'post' | 'story' = 'post'): Promise<Publication> {
    const { item, creative } = await fx.ready(a.client, orgA, a.user.id, format === 'story' ? { format: 'story', caption: null, script: 'Tela 1' } : {});
    const held = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
    const mediaId = `1790${Date.now() % 1_000_000}${++mediaCounter}`;
    return completePublication(admin, held, { containerId: `1780${mediaCounter}`, mediaId, permalink: null, accountName: account.accountName, externalAccountId: account.externalAccountId });
  }

  /** Moves the publication `agoMs` into the past and makes its row due now (nothing collected yet). */
  async function age(publicationId: string, agoMs: number, extra: Record<string, unknown> = {}) {
    const { error } = await admin
      .from('publication_metrics')
      .update({ published_at: new Date(Date.now() - agoMs).toISOString(), next_due_at: new Date(Date.now() - 1000).toISOString(), ...extra })
      .eq('publication_id', publicationId);
    expect(error).toBeNull();
  }

  /** Keeps every other row of org A out of the way (not due). */
  async function parkOthers(exceptPublicationId: string) {
    const { error } = await admin
      .from('publication_metrics')
      .update({ next_due_at: new Date(Date.now() + 365 * 24 * HOUR).toISOString() })
      .eq('organization_id', orgA.id)
      .eq('status', 'active')
      .neq('publication_id', exceptPublicationId);
    expect(error).toBeNull();
  }

  const state = (publicationId: string) => getPublicationMetrics(admin, orgA.id, publicationId);

  beforeAll(async () => {
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Metrics', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Metrics', segment: 'S', city: 'C', description: 'D' });
    for (const [client, org] of [[a.client, orgA], [b.client, orgB]] as const) {
      strategies[org.id] = (await activateStrategy(client, org.id, (await createStrategyDraft(client, org.id, activeStrategyInput(`Estratégia ${org.name}`))).id)).id;
    }
    const connected = await fx.connect(orgA, a.user.id);
    // The insights permission, as the OAuth of 4.1 stores it.
    account = await saveConnectedAccount(admin, {
      organizationId: orgA.id,
      platform: 'instagram',
      profile: { externalAccountId: connected.externalAccountId, accountName: connected.accountName, accountType: 'BUSINESS' },
      permissions: PERMISSIONS,
      expiresAt: connected.expiresAt ? new Date(connected.expiresAt) : null,
      connectedBy: a.user.id,
    });
    expect(account.id).toBe(connected.id);
    await storeToken(account);
  });

  afterAll(async () => {
    const ids = [orgA?.id, orgB?.id].filter(Boolean) as string[];
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
    if (admin && ids.length > 0) {
      for (const table of ['publication_metrics', 'publication_metric_snapshots', 'publications', 'social_accounts'] as const) {
        const { count } = await admin.from(table).select('*', { count: 'exact', head: true }).in('organization_id', ids);
        expect(count).toBe(0);
      }
    }
  });

  it('publication published → its publication_metrics row, due at once; members read it, others do not', async () => {
    const publication = await published();
    const row = (await state(publication.id))!;
    expect(row).toMatchObject({
      publicationId: publication.id,
      socialAccountId: account.id,
      externalAccountId: account.externalAccountId,
      mediaId: publication.mediaId,
      mediaKind: 'feed',
      source: 'publish',
      status: 'active',
      checkpoints: {},
      lockToken: null,
    });
    expect(Date.parse(row.publishedAt)).toBe(Date.parse(publication.completedAt!));
    // Due at once (the database clock may run a few seconds apart from this machine's).
    expect(Math.abs(Date.parse(row.nextDueAt!) - Date.now())).toBeLessThan(30_000);
    // Members read; another organization does not; nobody but the backend writes.
    expect((await getPublicationMetrics(a.client, orgA.id, publication.id))?.id).toBe(row.id);
    expect(await getPublicationMetrics(b.client, orgA.id, publication.id)).toBeNull();
    const forged = await a.client.from('publication_metrics').update({ status: 'failed' }).eq('id', row.id).select('id');
    expect(forged.data ?? []).toEqual([]);

    // The first tick only plans (no call): waits for 6 h.
    await parkOthers(publication.id);
    const { fake, calls } = reader();
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, waiting: 1 });
    expect(calls).toEqual([]);
    const planned = (await state(publication.id))!;
    expect(planned).toMatchObject({ status: 'active', nextCheckpoint: 'h6', lockToken: null });
    expect(Date.parse(planned.nextDueAt!) - Date.parse(planned.publishedAt)).toBe(6 * HOUR);
  });

  it('checkpoint due → one call → one append-only snapshot (null ≠ 0, versions, hash); never duplicated', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const { fake, calls } = reader();
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, collected: 1 });
    expect(calls).toEqual([publication.mediaId]);

    const [snapshot] = await listMetricSnapshots(a.client, orgA.id, publication.id);
    const requested = metricsToRequest('feed');
    expect(snapshot).toMatchObject({ checkpoint: 'h6', mediaKind: 'feed', apiVersion: 'v25.0', catalogVersion: INSIGHTS_CATALOG.version, requestedMetrics: requested, unsupportedMetrics: [], complete: false });
    expect(snapshot.metricValues.reach).toBe(0); // a real 0
    expect(snapshot.metricValues.likes).toBeNull(); // not returned: null, not 0
    expect(snapshot.valuesHash).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshot.ageSeconds).toBeGreaterThanOrEqual(6 * 3600);
    expect(requested).not.toContain('reposts');
    const after = (await state(publication.id))!;
    expect(after).toMatchObject({ status: 'active', nextCheckpoint: 'h24', attemptsTotal: 1, checkpoints: { h6: { status: 'collected', attempts: 1 } } });

    // Append-only: nobody updates a snapshot (not even the backend); users never insert.
    const update = await admin.from('publication_metric_snapshots').update({ complete: true }).eq('id', snapshot.id);
    expect(update.error).not.toBeNull();
    const remove = await admin.from('publication_metric_snapshots').delete().eq('id', snapshot.id);
    expect(remove.error).not.toBeNull();
    const forged = await a.client.from('publication_metric_snapshots').insert({ ...{ organization_id: orgA.id, publication_metric_id: after.id, publication_id: publication.id, checkpoint: 'h24', media_kind: 'feed', media_id: '1', due_at: 'now', collected_at: 'now', age_seconds: 1, api_version: 'v25.0', catalog_version: 'x', requested_metrics: ['reach'], metric_values: { reach: 1 }, complete: true, values_hash: 'a'.repeat(64) } });
    expect(forged.error).not.toBeNull();
    // Text or a default would not pass the database either.
    const text = await admin.from('publication_metric_snapshots').insert({ organization_id: orgA.id, publication_metric_id: after.id, publication_id: publication.id, checkpoint: 'h24', media_kind: 'feed', media_id: '1', due_at: new Date().toISOString(), collected_at: new Date().toISOString(), age_seconds: 1, api_version: 'v25.0', catalog_version: 'x', requested_metrics: ['reach'], metric_values: { reach: '12' }, complete: true, values_hash: 'a'.repeat(64) });
    expect(text.error?.code).toBe('23514');

    // The same checkpoint again (a second claim recording h6): ignored, still one snapshot.
    await age(publication.id, 6 * HOUR + 120_000, { checkpoints: {} });
    const [claimed] = await claimDueMetrics(admin, { limit: 1, staleAfterMs: 300_000, requiredPermission: INSIGHTS_PERMISSION, horizonMs: { feed: 1, story: 1 }, organizationId: orgA.id });
    expect(claimed.publicationId).toBe(publication.id);
    const again = await recordMetricCheckpoint(admin, claimed, { ...claimed, status: 'active', nextDueAt: new Date().toISOString() }, { ...snapshot, metricValues: { reach: 999 } });
    expect(again).toBe(true);
    const snapshots = await listMetricSnapshots(admin, orgA.id, publication.id);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].metricValues.reach).toBe(0);
  });

  it('temporary failure → retry later → collected', async () => {
    const publication = await published();
    await age(publication.id, 24 * HOUR + 60_000);
    await parkOthers(publication.id);
    let down = 1;
    const { fake, calls } = reader(async (_id, metricsAsked) => {
      if (down-- > 0) throw failure('temporary', { status: 500, code: 2 });
      return Object.fromEntries(metricsAsked.map((m) => [m, 7]));
    });
    const before = Date.now();
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, retryScheduled: 1 });
    const waiting = (await state(publication.id))!;
    // h6 was missed (its window passed); h24 waits ~10 min (±20 %).
    expect(waiting).toMatchObject({ status: 'active', nextCheckpoint: 'h24', lastErrorCode: 'temporary', lastPlatformStatus: 500, lastPlatformCode: 2, checkpoints: { h6: { status: 'missed' }, h24: { status: 'pending', attempts: 1 } } });
    const delay = Date.parse(waiting.nextDueAt!) - before;
    expect(delay).toBeGreaterThan(0.75 * 600_000);
    expect(delay).toBeLessThan(1.25 * 600_000 + 5000);
    // Not before its time.
    expect((await runMetricsPhase(metrics(fake))).claimed).toBe(0);

    await admin.from('publication_metrics').update({ next_due_at: new Date(Date.now() - 1000).toISOString() }).eq('publication_id', publication.id);
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, collected: 1 });
    expect(calls).toHaveLength(2);
    expect((await state(publication.id))!).toMatchObject({ nextCheckpoint: 'h72', lastErrorCode: null, checkpoints: { h24: { status: 'collected', attempts: 2 } } });
    expect((await listMetricSnapshots(admin, orgA.id, publication.id)).map((s) => s.checkpoint)).toEqual(['h24']);
  });

  it('permanent error (media gone) → failed, no more calls, history kept', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const { fake, calls } = reader(async () => {
      throw failure('media_unavailable', { status: 400, code: 100, subcode: 33 });
    });
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, failed: 1 });
    const row = (await state(publication.id))!;
    expect(row).toMatchObject({ status: 'failed', nextDueAt: null, lastErrorCode: 'media_unavailable', lastPlatformSubcode: 33, checkpoints: { h6: { status: 'failed', error: 'media_unavailable' } } });
    expect(row.completedAt).not.toBeNull();
    // Final: never claimed again.
    expect((await runMetricsPhase(metrics(fake))).claimed).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('media that never answers (500 / code 2): 3 calls, the checkpoint fails, the next one is still tried', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const { fake, calls } = reader(async () => {
      throw failure('temporary', { status: 500, code: 2 });
    });
    for (let i = 0; i < 5; i++) {
      await runMetricsPhase(metrics(fake));
      const row = (await state(publication.id))!;
      if (row.nextCheckpoint !== 'h6') break;
      await admin.from('publication_metrics').update({ next_due_at: new Date(Date.now() - 1000).toISOString() }).eq('publication_id', publication.id);
    }
    expect(calls).toHaveLength(3);
    const row = (await state(publication.id))!;
    expect(row).toMatchObject({ status: 'active', nextCheckpoint: 'h24', attemptsTotal: 3, checkpoints: { h6: { status: 'failed', attempts: 3, error: 'temporary' } } });
    // Not due before 24 h: no retry loop.
    expect((await runMetricsPhase(metrics(fake))).claimed).toBe(0);
    expect(calls).toHaveLength(3);
  });

  it('invalid token → the collection pauses (account flagged); a reconnection resumes it', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const bad = reader(async () => {
      throw failure('token_invalid', { status: 400, code: 190 });
    });
    expect(await runMetricsPhase(metrics(bad.fake))).toMatchObject({ claimed: 1, paused: 1 });
    expect((await state(publication.id))!).toMatchObject({ status: 'paused', pauseReason: 'token_invalid', lockToken: null });
    // Every active collection of the account is paused, not only this one.
    const { count: active } = await admin.from('publication_metrics').select('*', { count: 'exact', head: true }).eq('social_account_id', account.id).eq('status', 'active');
    expect(active).toBe(0);
    expect((await getSocialAccount(admin, orgA.id))!).toMatchObject({ status: 'needs_reauth', lastErrorCode: 'token_expired' });
    // Paused: nothing is claimed while the account is not reconnected.
    expect((await runMetricsPhase(metrics(bad.fake))).claimed).toBe(0);
    expect(bad.calls).toHaveLength(1);

    // Reconnecting the SAME account updates the same row and resumes the collection.
    const reconnected = await saveConnectedAccount(admin, {
      organizationId: orgA.id,
      platform: 'instagram',
      profile: { externalAccountId: account.externalAccountId, accountName: account.accountName, accountType: 'BUSINESS' },
      permissions: PERMISSIONS,
      expiresAt: account.expiresAt ? new Date(account.expiresAt) : null,
      connectedBy: a.user.id,
    });
    expect(reconnected.id).toBe(account.id);
    expect(reconnected.status).toBe('connected');
    // Every paused collection of the account resumes (due now: each is planned again; only this one has a checkpoint open).
    const good = reader();
    const resumed = await runMetricsPhase(metrics(good.fake));
    expect(resumed.claimed).toBeGreaterThan(1);
    expect(resumed.paused).toBe(0);
    expect(good.calls).toContain(publication.mediaId);
    const { count: stillPaused } = await admin.from('publication_metrics').select('*', { count: 'exact', head: true }).eq('social_account_id', account.id).eq('status', 'paused');
    expect(stillPaused).toBe(0);
    expect((await state(publication.id))!).toMatchObject({ status: 'active', pauseReason: null, checkpoints: { h6: { status: 'collected' } } });
  });

  it('the connection cannot switch to another Instagram account (no silent switch)', async () => {
    const error = await reserveError(
      saveConnectedAccount(admin, {
        organizationId: orgA.id,
        platform: 'instagram',
        profile: { externalAccountId: '17841499999999999', accountName: 'outra.conta', accountType: 'BUSINESS' },
        permissions: PERMISSIONS,
        expiresAt: null,
        connectedBy: a.user.id,
      }),
    );
    expect(error).toBe('account_mismatch');
    expect((await getSocialAccount(admin, orgA.id))!).toMatchObject({ id: account.id, externalAccountId: account.externalAccountId });
  });

  it('two workers at the same instant → one collection', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const { fake, calls } = reader(async (_id, asked) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return Object.fromEntries(asked.map((m) => [m, 1]));
    });
    const [one, two] = await Promise.all([runMetricsPhase(metrics(fake)), runMetricsPhase(metrics(fake))]);
    expect(one.claimed + two.claimed).toBe(1);
    expect(one.collected + two.collected).toBe(1);
    expect(calls).toHaveLength(1);
    expect(await listMetricSnapshots(admin, orgA.id, publication.id)).toHaveLength(1);
  });

  it('a stale lock is taken over; the old holder can no longer write', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const claim = () => claimDueMetrics(admin, { limit: 5, staleAfterMs: 5 * 60_000, requiredPermission: INSIGHTS_PERMISSION, horizonMs: { feed: 33 * 24 * HOUR, story: 24 * HOUR }, organizationId: orgA.id });
    const [crashed] = await claim();
    expect(crashed.lockToken).toBeTruthy();
    // Held and fresh: nobody else takes it.
    expect(await claim()).toEqual([]);
    // The worker died: its lock goes stale.
    await admin.from('publication_metrics').update({ locked_at: new Date(Date.now() - 6 * 60_000).toISOString() }).eq('id', crashed.id);
    const { fake } = reader();
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, collected: 1 });
    // The crashed attempt wakes up: nothing it writes lands.
    expect(await recordMetricCheckpoint(admin, crashed, { ...crashed, status: 'failed', completedAt: new Date().toISOString(), nextDueAt: null }, null)).toBe(false);
    expect((await state(publication.id))!).toMatchObject({ status: 'active', nextCheckpoint: 'h24' });
  });

  it('a story past its 24 h ends expired_uncollected without calling the platform', async () => {
    const publication = await published('story');
    const row = (await state(publication.id))!;
    expect(row.mediaKind).toBe('story');
    await age(publication.id, 25 * HOUR);
    await parkOthers(publication.id);
    const { fake, calls } = reader();
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ claimed: 1, waiting: 0 });
    expect(calls).toEqual([]);
    const ended = (await state(publication.id))!;
    expect(ended).toMatchObject({ status: 'expired_uncollected', nextDueAt: null });
    expect(Object.values(ended.checkpoints).map((c) => c.status)).toEqual(['missed', 'missed', 'missed', 'missed']);
  });

  it('a story inside its window is collected at 2 h', async () => {
    const publication = await published('story');
    await age(publication.id, 2 * HOUR + 60_000);
    await parkOthers(publication.id);
    const { fake } = reader();
    expect(await runMetricsPhase(metrics(fake))).toMatchObject({ collected: 1 });
    const [snapshot] = await listMetricSnapshots(admin, orgA.id, publication.id);
    expect(snapshot).toMatchObject({ checkpoint: 'h2', mediaKind: 'story', requestedMetrics: metricsToRequest('story') });
  });

  it('backfill: bounded, only the missing rows; an old story is closed without a call', async () => {
    const story = await published('story');
    const post = await published();
    // As if they were published before the collection existed.
    for (const id of [story.id, post.id]) expect((await admin.from('publication_metrics').delete().eq('publication_id', id)).error).toBeNull();
    expect(await backfillMetrics(admin, { limit: 1, organizationId: orgA.id })).toBe(1);
    expect(await backfillMetrics(admin, { limit: 10, organizationId: orgA.id })).toBe(1);
    expect(await backfillMetrics(admin, { limit: 10, organizationId: orgA.id })).toBe(0);
    for (const id of [story.id, post.id]) expect((await state(id))!).toMatchObject({ source: 'backfill', status: 'active' });

    await age(story.id, 3 * 24 * HOUR);
    await parkOthers(story.id);
    const { fake, calls } = reader();
    await runMetricsPhase(metrics(fake));
    expect((await state(story.id))!.status).toBe('expired_uncollected');
    expect(calls).toEqual([]);
  });

  it('the scheduler tick runs the metrics phase after publishing and renewal', async () => {
    const publication = await published();
    await age(publication.id, 6 * HOUR + 60_000);
    await parkOthers(publication.id);
    const { fake, calls } = reader();
    const adapter = {
      platform: 'instagram',
      supports: publicationFormatFor,
      authorizeUrl: () => 'https://invalid.example',
      exchangeCode: async () => Promise.reject(new Error('not used')),
      publish: async () => Promise.reject(new Error('not used')),
      verify: async () => ({ externalAccountId: account.externalAccountId, accountName: account.accountName, accountType: 'BUSINESS' }),
      refresh: async () => Promise.reject(new Error('not used')),
      mediaInsights: fake.mediaInsights,
    } satisfies PublishingAdapter & InsightsReader;
    const deps = createSchedulerDeps(admin, createPublishingDeps(admin, adapter, TEST_KEYS), { organizationId: orgA.id });
    expect(deps.metrics).toBeTruthy();
    expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 0, metricsClaimed: 1, metricsCollected: 1 });
    expect(calls).toEqual([publication.mediaId]);
  });
});
