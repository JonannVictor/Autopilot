// LIVE — the scheduler publishes ONE REAL STORY on Instagram. Off by default;
// runs only with TEST_INSTAGRAM_SCHEDULER=1 and every guard below. Never run
// it against a client's account.
//
//   TEST_INSTAGRAM_SCHEDULER=1 npx vitest run --config vitest.live.config.mts tests/live/instagram-scheduler.live.test.ts
//
// A story (not a feed post): the Instagram API with Instagram Login cannot
// delete or hide media (DELETE /<media-id> is Facebook Login only), and a
// story disappears by itself after 24 hours. Delete it earlier in the app if
// you want.
//
// Needs the same as instagram-publish.live.test.ts: META_INSTAGRAM_APP_ID,
// META_INSTAGRAM_APP_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY, SUPABASE_SECRET_KEY,
// TEST_USER_A_*, TEST_INSTAGRAM_ACCESS_TOKEN and TEST_INSTAGRAM_USERNAME (the
// test refuses any other account).
//
// Flow: throwaway organization → account connected through the callback's
// path → approved story + approved creative (a 9:16 JPEG made here) →
// scheduled through public.schedule_publication → its time comes → the
// scheduler's run (claim → readiness → Publishing Engine) → published, with
// the attempt in the history → the next run has nothing to do.
//
// TEST_INSTAGRAM_SCHEDULER_VIA_CRON=1: instead of running the worker here,
// waits (up to 5 min) for the PRODUCTION clock (pg_cron → pg_net → the
// deployed /api/internal/scheduler) to publish it — the end-to-end check after
// a deploy. The organization is deleted at the end (TEST_INSTAGRAM_KEEP=1
// keeps it).

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveContent, insertContentDrafts } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { approveCreative, completeCreative, insertGeneratingCreative } from '@/lib/creative/repository';
import { creativePaths, uploadCreativeFiles, CREATIVES_BUCKET } from '@/lib/creative/storage';
import type { CreativeBrief } from '@/lib/creative/types';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { encryptToken } from '@/lib/publishing/crypto';
import { getPublication, listPublicationAttempts, saveConnectedAccount, saveToken } from '@/lib/publishing/repository';
import { getInstagramAdapter, getPublishingDeps } from '@/lib/publishing/server';
import { SecretToken } from '@/lib/publishing/types';
import { schedulePublication } from '@/lib/scheduler/repository';
import { createSchedulerDeps } from '@/lib/scheduler/server';
import { runSchedulerTick } from '@/lib/scheduler/worker';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import { activeStrategyInput, batch, TODAY, writtenDraft } from '../integration/content-fixtures';
import { deleteOwnedOrganizations, env, signIn, supabaseConfigured } from '../integration/helpers';

type Client = SupabaseClient<Database>;

const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const accessToken = process.env.TEST_INSTAGRAM_ACCESS_TOKEN ?? '';
const expectedUsername = (process.env.TEST_INSTAGRAM_USERNAME ?? '').replace(/^@/, '').trim();
const viaCron = process.env.TEST_INSTAGRAM_SCHEDULER_VIA_CRON === '1';
const enabled =
  process.env.TEST_INSTAGRAM_SCHEDULER === '1' &&
  supabaseConfigured &&
  Boolean(secretKey && accessToken && expectedUsername && process.env.META_INSTAGRAM_APP_ID && process.env.META_INSTAGRAM_APP_SECRET && process.env.SOCIAL_TOKEN_ENCRYPTION_KEY);

const BRIEF = {
  version: 1,
  format: 'story',
  preset: 'story',
  aspectRatio: '9:16',
  width: 1008,
  height: 1792,
  visualConcept: 'Teste do agendador.',
  subject: 'Teste.',
  environment: 'Teste.',
  composition: 'Teste.',
  mood: 'Neutro',
  lighting: 'Neutra',
  style: 'flat_graphic',
  colorPalette: ['#7c3aed'],
  textOverlay: { mode: 'none', position: 'bottom', headline: null, cta: null },
  typographyGuidance: '',
  logoUsage: 'none',
  negativeConstraints: [],
  warnings: [],
  writtenBy: null,
  recomposedFrom: null,
} satisfies CreativeBrief;

describe.skipIf(!enabled)('LIVE: the scheduler publishes a real story', () => {
  let a: Awaited<ReturnType<typeof signIn>>;
  let admin: Client;
  let org: Organization;

  beforeAll(async () => {
    admin = createSupabaseClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    a = await signIn(env.a);
    await deleteOwnedOrganizations(a.client, a.user.id);
    org = await createOrganization(a.client, { name: 'Org A Scheduler Live', segment: 'Teste', city: 'Recife', description: 'Organização de teste do agendador.' });
  });

  afterAll(async () => {
    if (process.env.TEST_INSTAGRAM_KEEP === '1' || !org) return;
    const { data: folders } = await admin.storage.from(CREATIVES_BUCKET).list(org.id, { limit: 100 });
    for (const folder of folders ?? []) {
      const { data: inner } = await admin.storage.from(CREATIVES_BUCKET).list(`${org.id}/${folder.name}`, { limit: 100 });
      const paths = (inner ?? []).map((file) => `${org.id}/${folder.name}/${file.name}`);
      if (paths.length > 0) await admin.storage.from(CREATIVES_BUCKET).remove(paths);
    }
    await deleteOwnedOrganizations(a.client, a.user.id);
  });

  it(
    'scheduled → due → claimed → published once, with the history',
    async () => {
      const adapter = getInstagramAdapter()!;
      const publishing = getPublishingDeps(admin)!;
      expect(adapter && publishing).toBeTruthy();

      // 1. Connect: the token must belong to the expected account.
      const token = new SecretToken(accessToken);
      const profile = await adapter.verify(token);
      expect(profile.accountName.toLowerCase()).toBe(expectedUsername.toLowerCase());
      const account = await saveConnectedAccount(admin, {
        organizationId: org.id,
        platform: 'instagram',
        profile,
        permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
        expiresAt: null,
        connectedBy: a.user.id,
      });
      const owner = { socialAccountId: account.id, organizationId: org.id };
      await saveToken(admin, owner, encryptToken(token, owner, publishing.keys), { issuedAt: new Date(), expiresAt: null });

      // 2. Approved story + approved creative (a real 9:16 JPEG).
      const strategy = await activateStrategy(a.client, org.id, (await createStrategyDraft(a.client, org.id, activeStrategyInput('Teste do agendador'))).id);
      const [item] = await insertContentDrafts(
        a.client,
        org.id,
        strategy.id,
        batch([writtenDraft({ format: 'story', plannedDate: TODAY, title: 'Teste do agendador do Autopilot', caption: null, cta: null })]),
      );
      const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1008" height="1792"><rect width="100%" height="100%" fill="#1e1b4b"/><text x="504" y="860" font-size="72" fill="#ffffff" text-anchor="middle" font-family="sans-serif">Autopilot</text><text x="504" y="960" font-size="40" fill="#c4b5fd" text-anchor="middle" font-family="sans-serif">teste do agendador</text><text x="504" y="1030" font-size="30" fill="#a1a1aa" text-anchor="middle" font-family="sans-serif">${stamp} UTC</text></svg>`;
      const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
      const generating = await insertGeneratingCreative(admin, { organizationId: org.id, contentId: item.id, preset: 'story', createdBy: a.user.id });
      const paths = creativePaths({ organizationId: org.id, contentId: item.id, version: generating.version, id: generating.id });
      await uploadCreativeFiles(admin, paths, { bases: [jpeg], finals: [jpeg], previews: [jpeg] });
      const completed = await completeCreative(admin, generating, {
        storagePath: paths.final,
        baseStoragePath: paths.base,
        width: 1008,
        height: 1792,
        byteSize: jpeg.length,
        provider: 'test',
        model: 'sharp-svg',
        quality: 'medium',
        prompt: 'Live scheduler test.',
        brief: BRIEF,
        briefVersion: 1,
        costUsd: 0,
        durationMs: 1,
        fallbacks: [],
        sourceFingerprint: creativeFingerprint(item),
      });
      const creative = await approveCreative(a.client, org.id, completed.id);
      const approved = await approveContent(a.client, org.id, item.id, item.updatedAt);

      // 3. Scheduled (as the "Agendar" route does), then its time comes.
      const scheduled = (await schedulePublication(admin, {
        organizationId: org.id,
        contentId: approved.id,
        creativeId: creative.id,
        socialAccountId: account.id,
        platform: 'instagram',
        format: 'story_image',
        requestedBy: a.user.id,
        scheduledFor: new Date(Date.now() + 10 * 60_000),
      }))!;
      expect(scheduled).toMatchObject({ status: 'scheduled', attempts: 0 });
      const due = await admin.from('publications').update({ scheduled_for: new Date(Date.now() - 1000).toISOString() }).eq('id', scheduled.id);
      expect(due.error).toBeNull();

      // 4. The scheduler publishes it.
      let published = null;
      if (viaCron) {
        const deadline = Date.now() + 5 * 60_000;
        while (Date.now() < deadline) {
          published = await getPublication(admin, org.id, scheduled.id);
          if (published && published.status !== 'scheduled' && published.status !== 'publishing') break;
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      } else {
        const summary = await runSchedulerTick(createSchedulerDeps(admin, publishing, { organizationId: org.id }));
        expect(summary).toMatchObject({ claimed: 1, published: 1 });
        published = await getPublication(admin, org.id, scheduled.id);
      }
      expect(published).toMatchObject({ status: 'published', attempts: 1, accountName: profile.accountName });
      expect(published!.mediaId ?? published!.containerId).toMatch(/^[0-9]+$/);
      console.info('[live] scheduled story published', JSON.stringify({ mediaId: published!.mediaId, permalink: published!.permalink, viaCron }));

      const history = await listPublicationAttempts(admin, org.id, scheduled.id);
      expect(history).toEqual([expect.objectContaining({ attempt: 1, trigger: 'scheduled', result: 'published' })]);

      // 5. Nothing left to do: no second publication.
      if (!viaCron) {
        const again = await runSchedulerTick(createSchedulerDeps(admin, publishing, { organizationId: org.id }));
        expect(again.claimed).toBe(0);
      }
    },
    6 * 60_000,
  );
});
