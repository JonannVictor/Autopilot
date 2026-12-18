// LIVE — publishes ONE REAL POST on Instagram. Off by default; runs only with
// TEST_INSTAGRAM_PUBLISH=1 and every guard below. Never run it against a
// client's account: use a professional test account that has a role on the
// Meta app (Instagram Tester) and that you authorized.
//
//   TEST_INSTAGRAM_PUBLISH=1 npx vitest run --config vitest.live.config.mts tests/live/instagram-publish.live.test.ts
//
// Needs (in .env.local / .env.test.local, never committed):
//   META_INSTAGRAM_APP_ID, META_INSTAGRAM_APP_SECRET, SOCIAL_TOKEN_ENCRYPTION_KEY,
//   SUPABASE_SECRET_KEY, TEST_USER_A_* (owns the throwaway test organization),
//   TEST_INSTAGRAM_ACCESS_TOKEN — a long-lived Instagram User token of the test
//     account ("API setup with Instagram login" → "Generate token"). OAuth
//     itself needs a browser; this test connects the account through the same
//     path the callback uses after the code exchange (verify → save account →
//     encrypt token);
//   TEST_INSTAGRAM_USERNAME — the test account's username. The test refuses to
//     publish if the token belongs to any other account.
//
// Flow: connect (verify the token, store it encrypted) → test organization,
// approved post + approved creative (a JPEG made here, 4:5) → checkPublishable
// → atomic reservation → runPublication (signed URL → container saved → status
// → media_publish → permalink) → published, with media id and permalink →
// idempotency: no second reservation, "already published", and the saved
// container answers PUBLISHED without publishing again.
//
// One post per run. The test organization is deleted at the end (the record of
// the publication goes with it; the Instagram post stays — delete it in the
// app if you want). TEST_INSTAGRAM_KEEP=1 keeps the organization.

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveContent, insertContentDrafts } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { approveCreative, completeCreative, insertGeneratingCreative } from '@/lib/creative/repository';
import { creativePaths, uploadCreativeFiles, CREATIVES_BUCKET } from '@/lib/creative/storage';
import type { CreativeBrief } from '@/lib/creative/types';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { getLivePublication, reservePublication, saveConnectedAccount, saveToken } from '@/lib/publishing/repository';
import { getInstagramAdapter, getPublishingDeps } from '@/lib/publishing/server';
import { checkPublishable, runPublication } from '@/lib/publishing/service';
import { SecretToken } from '@/lib/publishing/types';
import { encryptToken } from '@/lib/publishing/crypto';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import { activeStrategyInput, batch, TODAY, writtenDraft } from '../integration/content-fixtures';
import { deleteOwnedOrganizations, env, signIn, supabaseConfigured } from '../integration/helpers';

type Client = SupabaseClient<Database>;

const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const accessToken = process.env.TEST_INSTAGRAM_ACCESS_TOKEN ?? '';
const expectedUsername = (process.env.TEST_INSTAGRAM_USERNAME ?? '').replace(/^@/, '').trim();
const enabled =
  process.env.TEST_INSTAGRAM_PUBLISH === '1' &&
  supabaseConfigured &&
  Boolean(secretKey && accessToken && expectedUsername && process.env.META_INSTAGRAM_APP_ID && process.env.META_INSTAGRAM_APP_SECRET && process.env.SOCIAL_TOKEN_ENCRYPTION_KEY);

const BRIEF = {
  version: 1,
  format: 'post',
  preset: 'feed_portrait',
  aspectRatio: '4:5',
  width: 1024,
  height: 1280,
  visualConcept: 'Teste de publicação.',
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

describe.skipIf(!enabled)('LIVE: real Instagram publication (one post)', () => {
  let a: Awaited<ReturnType<typeof signIn>>;
  let admin: Client;
  let org: Organization;

  beforeAll(async () => {
    admin = createSupabaseClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    a = await signIn(env.a);
    await deleteOwnedOrganizations(a.client, a.user.id);
    org = await createOrganization(a.client, { name: 'Org A Instagram Live', segment: 'Teste', city: 'Recife', description: 'Organização de teste da publicação real.' });
  });

  afterAll(async () => {
    if (process.env.TEST_INSTAGRAM_KEEP === '1' || !org) return;
    const { data: files } = await admin.storage.from(CREATIVES_BUCKET).list(org.id, { limit: 100 });
    for (const folder of files ?? []) {
      const { data: inner } = await admin.storage.from(CREATIVES_BUCKET).list(`${org.id}/${folder.name}`, { limit: 100 });
      const paths = (inner ?? []).map((file) => `${org.id}/${folder.name}/${file.name}`);
      if (paths.length > 0) await admin.storage.from(CREATIVES_BUCKET).remove(paths);
    }
    await deleteOwnedOrganizations(a.client, a.user.id);
  });

  it('connects, publishes once, confirms the media and permalink, and never publishes twice', async () => {
    const adapter = getInstagramAdapter()!;
    const deps = getPublishingDeps(admin)!;
    expect(adapter && deps).toBeTruthy();

    // 1. Connect: the token must be the expected test account (guard against the wrong account).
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
    await saveToken(admin, owner, encryptToken(token, owner, deps.keys), { issuedAt: new Date(), expiresAt: null });

    // 2. Approved content + approved creative (a real 4:5 JPEG).
    const strategy = await activateStrategy(a.client, org.id, (await createStrategyDraft(a.client, org.id, activeStrategyInput('Teste de publicação'))).id);
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const [item] = await insertContentDrafts(
      a.client,
      org.id,
      strategy.id,
      batch([writtenDraft({ plannedDate: TODAY, title: 'Teste de publicação do Autopilot', caption: `Teste de publicação do Autopilot (conta de teste) — ${stamp}`, cta: null })]),
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1280"><rect width="100%" height="100%" fill="#1e1b4b"/><text x="512" y="600" font-size="64" fill="#ffffff" text-anchor="middle" font-family="sans-serif">Autopilot</text><text x="512" y="690" font-size="36" fill="#c4b5fd" text-anchor="middle" font-family="sans-serif">teste de publicação</text></svg>`;
    const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
    const generating = await insertGeneratingCreative(admin, { organizationId: org.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
    const paths = creativePaths({ organizationId: org.id, contentId: item.id, version: generating.version, id: generating.id });
    await uploadCreativeFiles(admin, paths, { bases: [jpeg], finals: [jpeg], previews: [jpeg] });
    const completed = await completeCreative(admin, generating, {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: 1024,
      height: 1280,
      byteSize: jpeg.length,
      provider: 'test',
      model: 'sharp-svg',
      quality: 'medium',
      prompt: 'Live publishing test.',
      brief: BRIEF,
      briefVersion: 1,
      costUsd: 0,
      durationMs: 1,
      fallbacks: [],
      sourceFingerprint: creativeFingerprint(item),
    });
    const creative = await approveCreative(a.client, org.id, completed.id);
    const approved = await approveContent(a.client, org.id, item.id, item.updatedAt);

    // 3. Publish (same path as POST /api/publishing/instagram).
    const plan = checkPublishable({
      content: { id: approved.id, status: approved.status, format: approved.format, caption: approved.caption, fingerprint: creativeFingerprint(approved) },
      creative,
      account,
      existing: null,
    });
    const reserved = (await reservePublication(admin, {
      organizationId: org.id,
      contentId: approved.id,
      creativeId: creative.id,
      socialAccountId: account.id,
      platform: 'instagram',
      format: plan.format,
      requestedBy: a.user.id,
    }))!;
    expect(reserved).toMatchObject({ status: 'publishing', attempts: 1 });
    const result = await runPublication({ publication: reserved, plan, creativeOrigin: { provider: 'test', model: 'sharp-svg' } }, deps);

    // 4. Confirmed: media id, permalink when the platform gives it.
    expect(result.status).toBe('published');
    const published = (await getLivePublication(admin, org.id, approved.id))!;
    expect(published).toMatchObject({ status: 'published', accountName: profile.accountName });
    expect(published.mediaId).toMatch(/^[0-9]+$/);
    expect(published.containerId).toMatch(/^[0-9]+$/);
    if (published.permalink) expect(published.permalink).toMatch(/^https:\/\/(www\.)?instagram\.com\//);
    console.info('[live] published', JSON.stringify({ mediaId: published.mediaId, permalink: published.permalink }));

    // 5. Idempotency: no second reservation, "already published", and the
    //    saved container reports PUBLISHED without a new publish call.
    expect(await reservePublication(admin, { organizationId: org.id, contentId: approved.id, creativeId: creative.id, socialAccountId: account.id, platform: 'instagram', format: plan.format, requestedBy: a.user.id })).toBeNull();
    expect(() => checkPublishable({ content: { id: approved.id, status: approved.status, format: approved.format, caption: approved.caption, fingerprint: creativeFingerprint(approved) }, creative, account, existing: published })).toThrow(
      /already_published/,
    );
    let finalCalls = 0;
    const again = await adapter.publish(
      { token, externalAccountId: account.externalAccountId, imageUrl: 'https://invalid.example/never-used.jpg', caption: plan.caption, format: plan.format, existingContainerId: published.containerId, startedAt: new Date(published.startedAt!) },
      {
        onContainer: async () => {
          throw new Error('must not create a container');
        },
        beforePublish: async () => {
          finalCalls++;
        },
      },
    );
    expect(again.recovered).toBe(true);
    expect(finalCalls).toBe(0);
  });
});
