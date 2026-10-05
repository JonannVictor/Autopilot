// LIVE — Etapa 4.1 spike: what the Instagram API with Instagram Login REALLY
// answers for insights, with the account ALREADY CONNECTED to an organization
// (the Hineni test account). READ ONLY: nothing is published, nothing is
// written to the database (not even "last verified"), no token is refreshed.
// Off by default; runs only with TEST_INSTAGRAM_INSIGHTS=1.
//
//   TEST_INSTAGRAM_INSIGHTS=1 TEST_INSTAGRAM_INSIGHTS_ORG=<organization id> \
//     npx vitest run --config vitest.live.config.mts tests/live/instagram-insights.live.test.ts
//
// Needs (in .env.local, never committed): META_INSTAGRAM_APP_ID,
// META_INSTAGRAM_APP_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY (the key that
// encrypted the stored token), NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY.
// Optional:
//   TEST_INSTAGRAM_INSIGHTS_MEDIA=<media id>  — the feed media to read (default: the latest feed media);
//   TEST_INSTAGRAM_INSIGHTS_GONE_MEDIA=<ids>  — media known to be gone (an expired story, a deleted post),
//                                               comma separated, to record the "media unavailable" answer;
//   TEST_INSTAGRAM_INSIGHTS_REPORT=<path>     — also writes the JSON report there.
//
// Probes, one metric per request (a single unsupported metric fails a whole
// request): every feed metric of the catalog on one real post, every story
// metric on a live story (when there is one: stories last 24 h), every
// account metric over the last 7 whole days, and GET /me?fields=followers_count,
// follows_count,media_count. Then the error cases that can be reached safely:
// a deprecated / wrong-kind metric, media that is gone, an id that never
// existed, a permission the app does not have (messages: a plain GET), and a
// story without enough viewers (only when one exists).
//
// The report holds metric names, numbers, Meta's error numbers and a
// sanitized message — never the token, an Authorization header or a URL.
// The test fails when a metric the catalog marks "confirmed" stops answering
// (drift after an API change) or when the report would carry a secret.

import { writeFileSync } from 'node:fs';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import {
  accountMetrics,
  INSIGHTS_CATALOG,
  INSIGHTS_PERMISSION,
  insightsKindOf,
  INSTAGRAM_API_VERSION,
  mediaMetricsOf,
  type InsightsMediaKind,
} from '@/lib/publishing/adapters/instagram-catalog';
import {
  classifyInsightsError,
  InsightsReadError,
  metricStatusFrom,
  platformHintOf,
  sanitizePlatformMessage,
  type InsightValue,
  type MediaSummary,
} from '@/lib/publishing/adapters/instagram-insights';
import { decryptToken } from '@/lib/publishing/crypto';
import { getSocialAccount, loadToken } from '@/lib/publishing/repository';
import { getInstagramAdapter, getPublishingKeys } from '@/lib/publishing/server';
import type { SecretToken } from '@/lib/publishing/types';
import type { Database } from '@/types/database';

const organizationId = (process.env.TEST_INSTAGRAM_INSIGHTS_ORG ?? '').trim();
const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
const enabled =
  process.env.TEST_INSTAGRAM_INSIGHTS === '1' &&
  /^[0-9a-f-]{36}$/i.test(organizationId) &&
  Boolean(secretKey && supabaseUrl && process.env.META_INSTAGRAM_APP_ID && process.env.META_INSTAGRAM_APP_SECRET && process.env.SOCIAL_TOKEN_ENCRYPTION_KEY);

type Probe = {
  target: string;
  metric: string;
  breakdown?: string;
  ok: boolean;
  status?: string;
  value?: number | null;
  period?: string | null;
  breakdownKeys?: string[];
  httpStatus?: number;
  metaCode?: number;
  metaSubcode?: number;
  metaType?: string;
  category?: string;
  hint?: string;
  message?: string | null;
};

function failure(target: string, metric: string, error: unknown, breakdown?: string): Probe {
  if (!(error instanceof InsightsReadError)) return { target, metric, breakdown, ok: false, category: 'exception', message: error instanceof Error ? error.name : 'unknown' };
  return {
    target,
    metric,
    breakdown,
    ok: false,
    httpStatus: error.detail.status,
    metaCode: error.detail.code,
    metaSubcode: error.detail.subcode,
    metaType: error.detail.type,
    category: error.category,
    hint: error.detail.hint,
    message: error.platformMessage,
  };
}

function success(target: string, metric: string, values: InsightValue[], breakdown?: string): Probe {
  const found = values.find((value) => value.name === metric) ?? values[0];
  return {
    target,
    metric,
    breakdown,
    ok: true,
    value: found?.value ?? null,
    period: found?.period ?? null,
    breakdownKeys: found?.breakdown ? Object.keys(found.breakdown) : undefined,
  };
}

function wholeDaysBack(days: number): { since: Date; until: Date } {
  const until = new Date();
  until.setUTCHours(0, 0, 0, 0);
  return { since: new Date(until.getTime() - days * 86_400_000), until };
}

describe.skipIf(!enabled)('LIVE: Instagram insights spike (read only)', () => {
  it('records what the real API answers for media, stories, account insights and follower counts', async () => {
    const adapter = getInstagramAdapter()!;
    const keys = getPublishingKeys()!;
    expect(adapter && keys).toBeTruthy();
    const admin = createSupabaseClient<Database>(supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });

    // The account already connected to the organization: read, decrypt in memory, never written back.
    const account = (await getSocialAccount(admin, organizationId, 'instagram'))!;
    expect(account).toBeTruthy();
    expect(account.status).toBe('connected');
    const owner = { socialAccountId: account.id, organizationId };
    const stored = (await loadToken(admin, owner))!;
    expect(stored).toBeTruthy();
    const token: SecretToken = decryptToken(stored, owner, keys);

    // The token belongs to the stored account (guard against reading another one).
    const profile = await adapter.verify(token);
    expect(profile.externalAccountId).toBe(account.externalAccountId);

    const probes: Probe[] = [];
    const report = {
      apiVersion: INSTAGRAM_API_VERSION,
      catalogVersion: INSIGHTS_CATALOG.version,
      ranAt: new Date().toISOString(),
      account: {
        username: profile.accountName,
        accountType: profile.accountType,
        permissionsRecorded: account.permissions,
        insightsPermissionRecorded: account.permissions.includes(INSIGHTS_PERMISSION),
      },
      followers: null as null | Record<string, unknown>,
      media: {} as Partial<Record<InsightsMediaKind, (MediaSummary & { ageHours: number | null }) | null>>,
      probes,
      combined: {} as Record<string, unknown>,
      errorCases: [] as Probe[],
    };

    // 1. GET /me?fields=followers_count,follows_count,media_count
    try {
      const counts = await adapter.accountCounts(token);
      report.followers = { ok: true, ...counts };
    } catch (error) {
      report.followers = { ...failure('account_fields', 'followers_count,follows_count,media_count', error) };
    }

    // 2. Media of each kind (read only).
    const ageHours = (item: MediaSummary) => (item.timestamp ? Math.round((Date.now() - Date.parse(item.timestamp)) / 3_600_000) : null);
    const recent = await adapter.recentMedia(token, account.externalAccountId, 'media', 25);
    const wanted = process.env.TEST_INSTAGRAM_INSIGHTS_MEDIA?.trim();
    const feed =
      (wanted ? recent.find((item) => item.id === wanted) : null) ??
      recent.find((item) => insightsKindOf(item.mediaProductType) === 'feed' && item.mediaType === 'IMAGE') ??
      recent.find((item) => insightsKindOf(item.mediaProductType) === 'feed') ??
      null;
    report.media.feed = feed ? { ...feed, ageHours: ageHours(feed) } : null;
    const stories = await adapter.recentMedia(token, account.externalAccountId, 'stories', 10).catch(() => []);
    const story = stories.find((item) => insightsKindOf(item.mediaProductType) === 'story') ?? stories[0] ?? null;
    report.media.story = story ? { ...story, ageHours: ageHours(story) } : null;

    // 3. One metric per request, then the documented breakdown when there is one.
    for (const [kind, item] of [['feed', feed], ['story', story]] as const) {
      if (!item) continue;
      for (const [metric, spec] of mediaMetricsOf(kind)) {
        try {
          probes.push(success(`media:${kind}`, metric, await adapter.mediaInsights(token, item.id, [metric])));
        } catch (error) {
          probes.push(failure(`media:${kind}`, metric, error));
        }
        if (spec.breakdown) {
          try {
            probes.push(success(`media:${kind}`, metric, await adapter.mediaInsights(token, item.id, [metric], { breakdown: spec.breakdown }), spec.breakdown));
          } catch (error) {
            probes.push(failure(`media:${kind}`, metric, error, spec.breakdown));
          }
        }
      }
      // Everything that answered, in ONE request (what a collection would send).
      const working = [...new Set(probes.filter((p) => p.target === `media:${kind}` && p.ok && !p.breakdown).map((p) => p.metric))];
      if (working.length > 0) {
        try {
          const values = await adapter.mediaInsights(token, item.id, working);
          report.combined[kind] = { ok: true, metrics: working.length, returned: values.map((v) => v.name) };
        } catch (error) {
          report.combined[kind] = failure(`media:${kind}`, working.join(','), error);
        }
      }
    }

    // 4. Account insights over the last 7 whole days.
    const range = wholeDaysBack(7);
    for (const [metric, spec] of accountMetrics()) {
      for (const breakdown of [undefined, spec.breakdown].filter((b, i) => i === 0 || b)) {
        try {
          probes.push(success('account', metric, await adapter.accountInsights(token, account.externalAccountId, [metric], range, { breakdown }), breakdown));
        } catch (error) {
          probes.push(failure('account', metric, error, breakdown));
        }
      }
    }

    // 5. Error cases reachable without changing anything.
    if (feed) {
      for (const metric of ['impressions', 'replies', 'navigation']) {
        try {
          report.errorCases.push(success('case:feed_wrong_metric', metric, await adapter.mediaInsights(token, feed.id, [metric])));
        } catch (error) {
          report.errorCases.push(failure('case:feed_wrong_metric', metric, error));
        }
      }
    }
    const gone = (process.env.TEST_INSTAGRAM_INSIGHTS_GONE_MEDIA ?? '').split(',').map((id) => id.trim()).filter(Boolean);
    for (const id of [...gone, '17800000000000000']) {
      try {
        report.errorCases.push(success(`case:media_gone:${id === '17800000000000000' ? 'never_existed' : 'known_gone'}`, 'reach', await adapter.mediaInsights(token, id, ['reach'])));
      } catch (error) {
        report.errorCases.push(failure(`case:media_gone:${id === '17800000000000000' ? 'never_existed' : 'known_gone'}`, 'reach', error));
      }
    }
    // A permission this app never asks for (messages): what Meta answers when a
    // permission is missing. A plain read, made here only (the adapter has no
    // such call); only Meta's numbers and the sanitized message are kept.
    try {
      const url = new URL(`https://graph.instagram.com/${INSTAGRAM_API_VERSION}/me/conversations`);
      url.searchParams.set('platform', 'instagram');
      const response = await fetch(url, { headers: { authorization: `Bearer ${token.reveal()}` }, cache: 'no-store' });
      const body = (await response.json().catch(() => null)) as { error?: { code?: number; error_subcode?: number; type?: string; message?: string } } | null;
      report.errorCases.push({
        target: 'case:permission_missing:instagram_business_manage_messages',
        metric: 'conversations',
        ok: response.ok && !body?.error,
        httpStatus: response.status,
        metaCode: body?.error?.code,
        metaSubcode: body?.error?.error_subcode,
        metaType: body?.error?.type?.slice(0, 60),
        category: body?.error ? classifyInsightsError({ status: response.status, code: body.error.code, subcode: body.error.error_subcode, hint: platformHintOf(body.error.message) }) : undefined,
        message: sanitizePlatformMessage(body?.error?.message),
      });
    } catch (error) {
      report.errorCases.push(failure('case:permission_missing:instagram_business_manage_messages', 'conversations', error));
    }

    if (!story) report.errorCases.push({ target: 'case:story_not_enough_viewers', metric: 'reach', ok: false, category: 'not_reproduced', message: 'no live story on the account (stories last 24 h)' });

    // 6. Catalog status each probe implies, and drift against the catalog.
    // A metric is confirmed when any of its probes (plain or with its breakdown) gave a number.
    const implied: Record<string, string> = {};
    const rank = { confirmed: 2, unavailable: 1, unverified: 0 } as const;
    for (const probe of probes) {
      probe.status = metricStatusFrom(probe.ok ? { ok: true, value: probe.value ?? null, breakdown: probe.breakdownKeys } : { ok: false, category: (probe.category ?? 'unknown') as never });
      const key = `${probe.target}:${probe.metric}`;
      const previous = implied[key] as keyof typeof rank | undefined;
      if (!previous || rank[probe.status as keyof typeof rank] > rank[previous]) implied[key] = probe.status;
    }
    (report as Record<string, unknown>).implied = implied;

    const json = JSON.stringify(report, null, 2);
    console.info('[live] instagram insights spike\n' + json);
    if (process.env.TEST_INSTAGRAM_INSIGHTS_REPORT) writeFileSync(process.env.TEST_INSTAGRAM_INSIGHTS_REPORT, json);

    // Never a secret in what is recorded.
    expect(json).not.toContain(token.reveal());
    expect(json).not.toMatch(/access_token|authorization|bearer|graph\.instagram\.com|client_secret/i);

    // Drift: what the catalog calls confirmed must still answer (for the kinds probed now).
    for (const kind of ['feed', 'story'] as const) {
      if (!report.media[kind]) continue;
      for (const [metric, spec] of mediaMetricsOf(kind)) {
        if (spec.status === 'confirmed') expect(implied[`media:${kind}:${metric}`], `media:${kind}:${metric}`).toBe('confirmed');
      }
    }
    for (const [metric, spec] of accountMetrics()) {
      if (spec.status === 'confirmed') expect(implied[`account:${metric}`], `account:${metric}`).toBe('confirmed');
    }
    // The follower snapshot source must keep answering numbers.
    expect(report.followers).toMatchObject({ ok: true });
    expect(typeof report.followers?.followersCount).toBe('number');
  });
});
