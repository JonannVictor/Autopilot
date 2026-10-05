// LIVE — Etapa 4.2: the REAL collector reads the metrics of a REAL Hineni feed
// post and stores the snapshot. STRICTLY READ ONLY on Instagram: nothing is
// published, no token is refreshed, the OAuth is not touched. Off by default;
// runs only with TEST_INSTAGRAM_METRICS=1.
//
//   TEST_INSTAGRAM_METRICS=1 TEST_INSTAGRAM_METRICS_SOURCE_ORG=<Hineni organization id> \
//     npx vitest run --config vitest.live.config.mts tests/live/instagram-metrics.live.test.ts
//
// Needs (in .env.local / .env.test.local, never committed): META_INSTAGRAM_APP_ID,
// META_INSTAGRAM_APP_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY (the key that
// encrypted the stored token), NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY,
// TEST_USER_A_* (owner of the isolated test organization).
// Optional: TEST_INSTAGRAM_METRICS_MEDIA_ID=<feed media id> (default: the latest feed post).
//
// What happens:
//  1. the Hineni connection is READ (account + token decrypted in memory; never
//     written, the token is never copied anywhere);
//  2. GET /me (the token belongs to that account) and, without a media id,
//     GET /<IG_ID>/media (the latest feed post);
//  3. an isolated "Org A Metrics Live" organization gets the same Instagram
//     account (status only, NO token row) and a published publication pointing
//     at that real media id;
//  4. its publication_metrics row is LOCKED by this test right away (the
//     production cron never takes a fresh lock) and aged to 6 h, so the h6
//     window is open; the real collector runs on it with the token held in
//     memory: GET /<MEDIA_ID>/insights — one call;
//  5. the snapshot is checked (api/catalog versions, null ≠ 0, hash) and
//     printed; the test organization is deleted (cascade), and nothing of the
//     Hineni organization changed.
// The values are the post's lifetime values today (the media is older than
// 6 h): this checks the collection path, not the checkpoint's meaning.

import { randomUUID } from 'node:crypto';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { afterAll, describe, expect, it } from 'vitest';
import { processClaimedMetrics } from '@/lib/insights/collector';
import { metricsToRequest } from '@/lib/insights/policy';
import { getPublicationMetrics, listMetricSnapshots } from '@/lib/insights/repository';
import { createMetricsDeps } from '@/lib/insights/server';
import { createOrganization } from '@/lib/organization/repository';
import { INSIGHTS_CATALOG, INSIGHTS_PERMISSION, insightsKindOf } from '@/lib/publishing/adapters/instagram-catalog';
import { decryptToken } from '@/lib/publishing/crypto';
import { completePublication, getSocialAccount, loadToken, reservePublication, saveConnectedAccount } from '@/lib/publishing/repository';
import { getInstagramAdapter, getPublishingKeys } from '@/lib/publishing/server';
import type { SecretToken } from '@/lib/publishing/types';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import { activeStrategyInput } from '../integration/content-fixtures';
import { deleteOwnedOrganizations, env, signIn } from '../integration/helpers';
import { fixtures } from '../integration/publishing-fixtures';

const sourceOrg = (process.env.TEST_INSTAGRAM_METRICS_SOURCE_ORG ?? '').trim();
const mediaOverride = (process.env.TEST_INSTAGRAM_METRICS_MEDIA_ID ?? '').trim();
const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const enabled =
  process.env.TEST_INSTAGRAM_METRICS === '1' &&
  /^[0-9a-f-]{36}$/i.test(sourceOrg) &&
  (mediaOverride === '' || /^[0-9]{1,32}$/.test(mediaOverride)) &&
  Boolean(secretKey && supabaseUrl && env.a.email && env.a.password) &&
  Boolean(process.env.META_INSTAGRAM_APP_ID && process.env.META_INSTAGRAM_APP_SECRET && process.env.SOCIAL_TOKEN_ENCRYPTION_KEY);

const HOUR = 60 * 60 * 1000;

describe.skipIf(!enabled)('LIVE: metrics collection of a real Hineni feed post (read only)', () => {
  const admin = createSupabaseClient<Database>(supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  let owner: Awaited<ReturnType<typeof signIn>> | null = null;

  afterAll(async () => {
    if (owner) await deleteOwnedOrganizations(owner.client, owner.user.id);
  });

  it('collects the h6 snapshot of a real post through the real adapter, then cleans up', async () => {
    const adapter = getInstagramAdapter()!;
    const keys = getPublishingKeys()!;
    expect(adapter && keys).toBeTruthy();
    const calls: string[] = [];

    // 1. The Hineni connection: read only.
    const source = (await getSocialAccount(admin, sourceOrg, 'instagram'))!;
    expect(source).toMatchObject({ status: 'connected' });
    expect(source.permissions).toContain(INSIGHTS_PERMISSION);
    const sourceOwner = { socialAccountId: source.id, organizationId: sourceOrg };
    const token: SecretToken = decryptToken((await loadToken(admin, sourceOwner))!, sourceOwner, keys);
    const sourceBefore = source.updatedAt;
    const { count: sourceMetricsBefore } = await admin.from('publication_metrics').select('*', { count: 'exact', head: true }).eq('organization_id', sourceOrg);

    // 2. The token is that account's; the latest feed post (unless one was given).
    calls.push('GET /me');
    expect((await adapter.verify(token)).externalAccountId).toBe(source.externalAccountId);
    let mediaId = mediaOverride;
    let mediaTimestamp: string | null = null;
    if (!mediaId) {
      calls.push(`GET /${source.externalAccountId}/media`);
      const recent = await adapter.recentMedia(token, source.externalAccountId, 'media', 25);
      const post = recent.find((item) => insightsKindOf(item.mediaProductType) === 'feed' && item.mediaType === 'IMAGE') ?? recent.find((item) => insightsKindOf(item.mediaProductType) === 'feed');
      expect(post, 'the Hineni account has a feed post').toBeTruthy();
      mediaId = post!.id;
      mediaTimestamp = post!.timestamp;
    }

    // 3. The isolated test organization, with the same Instagram account (no token stored).
    owner = await signIn(env.a);
    await deleteOwnedOrganizations(owner.client, owner.user.id);
    const org = await createOrganization(owner.client, { name: 'Org A Metrics Live', segment: 'Teste', city: 'Recife', description: 'Teste de coleta.' });
    const strategies: Record<string, string> = {};
    strategies[org.id] = (await activateStrategy(owner.client, org.id, (await createStrategyDraft(owner.client, org.id, activeStrategyInput('Estratégia live'))).id)).id;
    const fx = fixtures(() => admin, strategies);
    const testAccount = await saveConnectedAccount(admin, {
      organizationId: org.id,
      platform: 'instagram',
      profile: { externalAccountId: source.externalAccountId, accountName: source.accountName, accountType: source.accountType },
      permissions: [...source.permissions],
      expiresAt: source.expiresAt ? new Date(source.expiresAt) : null,
      connectedBy: owner.user.id,
    });
    const { item, creative } = await fx.ready(owner.client, org, owner.user.id);
    const held = (await reservePublication(admin, fx.reserveInput(org, item, creative, testAccount, owner.user.id)))!;
    const publication = await completePublication(admin, held, { containerId: mediaId, mediaId, permalink: null, accountName: source.accountName, externalAccountId: source.externalAccountId });

    // 4. Lock the row at once (a fresh lock is never taken by the production cron), then age it to 6 h.
    const lockToken = randomUUID();
    const { data: locked, error: lockError } = await admin
      .from('publication_metrics')
      .update({ lock_token: lockToken, locked_at: new Date().toISOString(), published_at: new Date(Date.now() - 6 * HOUR - 60_000).toISOString(), next_due_at: new Date().toISOString() })
      .eq('publication_id', publication.id)
      .select('id');
    expect(lockError).toBeNull();
    expect(locked).toHaveLength(1);
    const row = (await getPublicationMetrics(admin, org.id, publication.id))!;
    expect(row).toMatchObject({ lockToken, mediaId, status: 'active', mediaKind: 'feed' });

    // The real collector and adapter; the token comes from memory, not from the test organization.
    const logs: Record<string, unknown>[] = [];
    const deps = {
      ...createMetricsDeps(admin, adapter, keys, { organizationId: org.id }),
      loadToken: async () => token,
      log: (_event: 'metrics', entry: Record<string, string | number | boolean | null>) => logs.push(entry),
    };
    calls.push(`GET /${mediaId}/insights`);
    const outcome = await processClaimedMetrics(row, deps);
    if (outcome.result !== 'collected') console.info('[live metrics] outcome', JSON.stringify({ outcome, logs }));
    expect(outcome).toEqual({ result: 'collected' });

    // 5. What was stored.
    const [snapshot] = await listMetricSnapshots(admin, org.id, publication.id);
    expect(snapshot).toMatchObject({ checkpoint: 'h6', mediaKind: 'feed', mediaId, apiVersion: 'v25.0', catalogVersion: INSIGHTS_CATALOG.version, requestedMetrics: metricsToRequest('feed') });
    expect(snapshot.requestedMetrics).not.toContain('reposts');
    for (const value of Object.values(snapshot.metricValues)) expect(value === null || (typeof value === 'number' && Number.isFinite(value))).toBe(true);
    expect(snapshot.valuesHash).toMatch(/^[0-9a-f]{64}$/);
    const after = (await getPublicationMetrics(admin, org.id, publication.id))!;
    expect(after).toMatchObject({ status: 'active', nextCheckpoint: 'h24', lockToken: null, attemptsTotal: 1, lastErrorCode: null });
    expect(JSON.stringify(logs)).not.toMatch(/IGAA|access_token|https?:/);

    console.info(
      '[live metrics] report',
      JSON.stringify(
        {
          apiVersion: snapshot.apiVersion,
          catalogVersion: snapshot.catalogVersion,
          mediaId,
          mediaTimestamp,
          checkpoint: snapshot.checkpoint,
          complete: snapshot.complete,
          unsupported: snapshot.unsupportedMetrics,
          values: snapshot.metricValues,
          valuesHash: snapshot.valuesHash,
          calls,
        },
        null,
        2,
      ),
    );

    // Cleanup: the test organization goes (cascade); the Hineni organization did not change.
    await deleteOwnedOrganizations(owner.client, owner.user.id);
    const { count: left } = await admin.from('publication_metrics').select('*', { count: 'exact', head: true }).eq('organization_id', org.id);
    expect(left).toBe(0);
    expect((await getSocialAccount(admin, sourceOrg, 'instagram'))!.updatedAt).toBe(sourceBefore);
    const { count: sourceMetricsAfter } = await admin.from('publication_metrics').select('*', { count: 'exact', head: true }).eq('organization_id', sourceOrg);
    expect(sourceMetricsAfter).toBe(sourceMetricsBefore);
  });
});
