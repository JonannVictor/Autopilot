// Creative Engine against the real Supabase project (migration 0018) and the
// running app: tenant isolation of rows and Storage objects, who reviews what
// (RLS + trigger), the backend-only columns, one generation per content,
// versions and the current one, failures and retry, tenant-safe paths,
// "ready to publish", and the /api/creatives guards over HTTP. Rows and files
// are written the way the backend does (service role, from .env.local) and
// read/reviewed as real test users. No image is generated: no cost.
//
// Roles: A owns org A (B is its admin); B owns org B. A has no membership in
// org B during the isolation tests, then becomes its member for the review
// tests. (A user owns at most one organization: migration 0009.)

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { approveContent, insertContentDrafts } from '@/lib/content/repository';
import { CreativeError } from '@/lib/creative/errors';
import { creativeFingerprint } from '@/lib/creative/planner';
import { publishingReadiness } from '@/lib/creative/readiness';
import {
  approveCreative,
  chooseCreative,
  completeCreative,
  expireStaleGenerations,
  failCreative,
  getCreative,
  insertGeneratingCreative,
  listContentCreatives,
  reopenCreative,
  type CompletedCreative,
} from '@/lib/creative/repository';
import { CREATIVES_BUCKET, creativePaths, signCreativeUrls, uploadCreativeFiles } from '@/lib/creative/storage';
import type { Creative, CreativeBrief } from '@/lib/creative/types';
import type { ContentItem } from '@/lib/content/types';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import { activeStrategyInput, batch, TODAY, writtenDraft } from './content-fixtures';
import { appConfigured, appFetch, CookieJar, deleteOwnedOrganizations, env, postForm, readFormFields, signIn, submitForm, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;
type Client = SupabaseClient<Database>;

const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const configured = supabaseConfigured && Boolean(secretKey);

/** The backend's client (service role), like lib/supabase/admin.ts. Test-only, never in the app bundle. */
function backend(): Client {
  return createSupabaseClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

let jpeg: Buffer;

const BRIEF = {
  version: 1,
  format: 'post',
  preset: 'feed_portrait',
  aspectRatio: '4:5',
  width: 1024,
  height: 1280,
  visualConcept: 'Test.',
  subject: 'Test.',
  environment: 'Test.',
  composition: 'Test.',
  mood: 'Test',
  lighting: 'Test',
  style: 'photographic',
  colorPalette: [],
  textOverlay: { mode: 'none', position: 'bottom', headline: null, cta: null },
  typographyGuidance: '',
  logoUsage: 'none',
  negativeConstraints: [],
  warnings: [],
  writtenBy: null,
  recomposedFrom: null,
} satisfies CreativeBrief;

describe.skipIf(!configured)('Supabase: creatives (rows, Storage, review)', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  let strategies: Record<string, string>;

  async function content(client: Client, org: Organization, overrides: Parameters<typeof writtenDraft>[0] = {}): Promise<ContentItem> {
    const [item] = await insertContentDrafts(client, org.id, strategies[org.id], batch([writtenDraft({ plannedDate: TODAY, ...overrides })]));
    return item;
  }

  /** What the backend does when an image is ready: files under the row's path, then the row. */
  async function ready(creative: Creative, item: Pick<ContentItem, 'format' | 'title' | 'cta'>): Promise<Creative> {
    const paths = creativePaths({ organizationId: creative.organizationId, contentId: creative.contentId, version: creative.version, id: creative.id });
    await uploadCreativeFiles(admin, paths, { bases: [jpeg], finals: [jpeg], previews: [jpeg] });
    return completeCreative(admin, creative, done(paths, creativeFingerprint(item)));
  }

  function done(paths: { final: string; base: string }, fingerprint: string): CompletedCreative {
    return {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: 1024,
      height: 1280,
      byteSize: jpeg.length,
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      quality: 'medium',
      prompt: 'Test prompt.',
      brief: BRIEF,
      briefVersion: 1,
      costUsd: 0.05,
      durationMs: 1000,
      fallbacks: ['logo_missing'],
      sourceFingerprint: fingerprint,
    };
  }

  async function generated(org: Organization, item: ContentItem, createdBy: string) {
    const creative = await insertGeneratingCreative(admin, { organizationId: org.id, contentId: item.id, preset: 'feed_portrait', createdBy });
    return ready(creative, item);
  }

  beforeAll(async () => {
    jpeg = await sharp({ create: { width: 64, height: 80, channels: 3, background: '#7c3aed' } }).jpeg().toBuffer();
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Creatives', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Creatives', segment: 'S', city: 'C', description: 'D' });
    const asAdmin = await a.client.from('organization_members').insert({ organization_id: orgA.id, user_id: b.user.id, role: 'admin' });
    if (asAdmin.error) throw asAdmin.error;
    strategies = {};
    for (const [client, org] of [[a.client, orgA], [b.client, orgB]] as const) {
      strategies[org.id] = (await activateStrategy(client, org.id, (await createStrategyDraft(client, org.id, activeStrategyInput(`Estratégia ${org.name}`))).id)).id;
    }
  });

  afterAll(async () => {
    // Files first (rows go with the organizations, files do not).
    if (admin) {
      for (const org of [orgA, orgB].filter(Boolean)) {
        const { data: folders } = await admin.storage.from(CREATIVES_BUCKET).list(org.id, { limit: 1000 });
        for (const folder of folders ?? []) {
          const { data: files } = await admin.storage.from(CREATIVES_BUCKET).list(`${org.id}/${folder.name}`, { limit: 1000 });
          const paths = (files ?? []).map((file) => `${org.id}/${folder.name}/${file.name}`);
          if (paths.length > 0) await admin.storage.from(CREATIVES_BUCKET).remove(paths);
        }
      }
    }
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  // ---------------------------------------------------------------------------
  // Tenant isolation
  // ---------------------------------------------------------------------------

  describe('tenant isolation', () => {
    it("organization A never sees, signs, downloads or changes organization B's creative", async () => {
      const item = await content(b.client, orgB);
      const creative = await generated(orgB, item, b.user.id);

      expect(await getCreative(a.client, orgB.id, creative.id)).toBeNull();
      const { data: rows } = await a.client.from('content_creatives').select('id').eq('id', creative.id);
      expect(rows).toEqual([]);

      expect((await signCreativeUrls(a.client, [creative.storagePath!])).size).toBe(0);
      const download = await a.client.storage.from(CREATIVES_BUCKET).download(creative.storagePath!);
      expect(download.data).toBeNull();
      const listing = await a.client.storage.from(CREATIVES_BUCKET).list(`${orgB.id}/${item.id}`);
      expect(listing.data ?? []).toEqual([]);

      await expect(chooseCreative(a.client, orgB.id, creative.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      const crafted = await a.client.from('content_creatives').update({ status: 'approved' }).eq('id', creative.id).select('id');
      expect(crafted.data ?? []).toEqual([]);
      expect((await getCreative(b.client, orgB.id, creative.id))?.status).toBe('ready');
    });

    it("a creative can never point at another organization's content or path", async () => {
      const mine = await content(a.client, orgA);
      const theirs = await content(b.client, orgB);
      // Composite FK: content of org B under org A.
      const crossContent = await admin.from('content_creatives').insert({ organization_id: orgA.id, content_id: theirs.id, version: 1, preset: 'feed_portrait' });
      expect(crossContent.error?.code).toBe('23503');

      // Storage path of another organization: refused by the row's CHECK.
      const creative = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: mine.id, preset: 'feed_portrait', createdBy: a.user.id });
      const foreign = creativePaths({ organizationId: orgB.id, contentId: theirs.id, version: creative.version, id: creative.id });
      await expect(completeCreative(admin, creative, done(foreign, creativeFingerprint(mine)))).rejects.toMatchObject({ code: '23514' });
      await failCreative(admin, creative.id, { errorCode: 'storage_failed', durationMs: 1 });
    });
  });

  // ---------------------------------------------------------------------------
  // Who does what
  // ---------------------------------------------------------------------------

  describe('review permissions', () => {
    beforeAll(async () => {
      // From here on, A is a member of org B.
      const asMember = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
      if (asMember.error) throw asMember.error;
    });

    it('a member reads the creatives (and their files) of the organization', async () => {
      const item = await content(b.client, orgB);
      const creative = await generated(orgB, item, b.user.id);
      const read = await getCreative(a.client, orgB.id, creative.id);
      expect(read).toMatchObject({ status: 'ready', isCurrent: true, provider: 'openai', model: 'gpt-image-2.5-flare', costUsd: 0.05, fallbacks: ['logo_missing'] });
      const urls = await signCreativeUrls(a.client, [creative.storagePath!]);
      expect(urls.get(creative.storagePath!)).toMatch(/^https:\/\//);
      const file = await fetch(urls.get(creative.storagePath!)!);
      expect(file.status).toBe(200);
      expect(file.headers.get('content-type')).toBe('image/jpeg');
    });

    it('a member cannot approve; the owner can, and the database stamps who approved', async () => {
      const item = await content(b.client, orgB);
      const creative = await generated(orgB, item, b.user.id);
      await expect(approveCreative(a.client, orgB.id, creative.id)).rejects.toMatchObject({ code: '42501' });
      expect((await getCreative(b.client, orgB.id, creative.id))?.status).toBe('ready');

      const approved = await approveCreative(b.client, orgB.id, creative.id);
      expect(approved).toMatchObject({ status: 'approved', approvedBy: b.user.id });
      expect(approved.approvedAt).not.toBeNull();

      await expect(reopenCreative(a.client, orgB.id, creative.id)).rejects.toMatchObject({ code: '42501' });
      const reopened = await reopenCreative(b.client, orgB.id, creative.id);
      expect(reopened).toMatchObject({ status: 'ready', approvedBy: null, approvedAt: null });
    });

    it('an admin approves too (owner/admin, like content approval)', async () => {
      const item = await content(a.client, orgA);
      const creative = await generated(orgA, item, a.user.id);
      expect(await approveCreative(b.client, orgA.id, creative.id)).toMatchObject({ status: 'approved', approvedBy: b.user.id });
    });

    it('users never write the backend columns, never create or delete versions', async () => {
      const item = await content(a.client, orgA);
      const creative = await generated(orgA, item, a.user.id);
      for (const values of [
        { storage_path: `${orgA.id}/x.jpg` },
        { provider: 'fake' },
        { model: 'fake' },
        { cost_usd: 0 },
        { approved_by: a.user.id },
        { approved_at: new Date().toISOString() },
        { source_fingerprint: 'a'.repeat(32) },
      ]) {
        const result = await a.client.from('content_creatives').update(values).eq('id', creative.id);
        expect(result.error?.code, JSON.stringify(values)).toBe('42501');
      }
      // Even the owner cannot jump to "ready" or invent a status.
      const generating = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: (await content(a.client, orgA)).id, preset: 'feed_portrait', createdBy: a.user.id });
      const toReady = await a.client.from('content_creatives').update({ status: 'ready' }).eq('id', generating.id);
      expect(toReady.error?.code).toBe('23514');
      await failCreative(admin, generating.id, { errorCode: 'unexpected', durationMs: 1 });

      const insert = await a.client.from('content_creatives').insert({ organization_id: orgA.id, content_id: item.id, version: 99, preset: 'feed_portrait' });
      expect(insert.error?.code).toBe('42501');
      const removal = await a.client.from('content_creatives').delete().eq('id', creative.id).select('id');
      expect(removal.error?.code).toBe('42501');
      expect(await getCreative(a.client, orgA.id, creative.id)).not.toBeNull();

      // No user writes files in the bucket, not even in their own organization's folder.
      const upload = await a.client.storage.from(CREATIVES_BUCKET).upload(`${orgA.id}/${item.id}/forged.jpg`, jpeg, { contentType: 'image/jpeg' });
      expect(upload.error).not.toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Versions
  // ---------------------------------------------------------------------------

  describe('versions', () => {
    it('allows a single generation in progress per content', async () => {
      const item = await content(a.client, orgA);
      const first = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
      await expect(insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id })).rejects.toEqual(
        new CreativeError('already_generating'),
      );
      await ready(first, item);
      // Once it finished, a new one can start.
      const second = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
      expect(second.version).toBe(2);
      await failCreative(admin, second.id, { errorCode: 'image_failed', durationMs: 5 });
    });

    it('regeneration adds a version, keeps the previous one, and only one is current', async () => {
      const item = await content(a.client, orgA);
      const v1 = await generated(orgA, item, a.user.id);
      const v2 = await generated(orgA, item, a.user.id);
      const v3 = await generated(orgA, item, a.user.id);
      const versions = await listContentCreatives(a.client, orgA.id, item.id);
      expect(versions.map((v) => [v.version, v.status, v.isCurrent])).toEqual([
        [1, 'ready', false],
        [2, 'ready', false],
        [3, 'ready', true],
      ]);
      expect(new Set([v1.storagePath, v2.storagePath, v3.storagePath]).size).toBe(3);
    });

    it('choosing a version makes it the only current one; a member may choose while nothing is approved', async () => {
      const item = await content(b.client, orgB);
      const v1 = await generated(orgB, item, b.user.id);
      await generated(orgB, item, b.user.id);
      const chosen = await chooseCreative(a.client, orgB.id, v1.id); // A is a member of org B
      expect(chosen.isCurrent).toBe(true);
      const versions = await listContentCreatives(b.client, orgB.id, item.id);
      expect(versions.filter((v) => v.isCurrent).map((v) => v.version)).toEqual([1]);
      // Unsetting the current one directly is refused (choose another instead).
      const unset = await b.client.from('content_creatives').update({ is_current: false }).eq('id', v1.id);
      expect(unset.error?.code).toBe('23514');
    });

    it('an approved current version is replaced only by an owner/admin, and loses its approval', async () => {
      const item = await content(b.client, orgB);
      const v1 = await generated(orgB, item, b.user.id);
      await approveCreative(b.client, orgB.id, v1.id);
      // A new version does not take an approved one's place by itself.
      const v2 = await generated(orgB, item, b.user.id);
      expect(v2.isCurrent).toBe(false);
      await expect(chooseCreative(a.client, orgB.id, v2.id)).rejects.toMatchObject({ code: '42501', hint: 'creative_current_approved' });
      await chooseCreative(b.client, orgB.id, v2.id);
      const versions = await listContentCreatives(b.client, orgB.id, item.id);
      expect(versions.map((v) => [v.version, v.status, v.isCurrent, v.approvedAt])).toEqual([
        [1, 'ready', false, null],
        [2, 'ready', true, null],
      ]);
    });

    it('only the current, finished version can be approved', async () => {
      const item = await content(a.client, orgA);
      const v1 = await generated(orgA, item, a.user.id);
      await generated(orgA, item, a.user.id);
      await expect(approveCreative(a.client, orgA.id, v1.id)).rejects.toMatchObject({ code: '23514' });
    });

    it('a failure is recorded with its code; retrying creates the next version', async () => {
      const item = await content(a.client, orgA);
      const failed = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
      await failCreative(admin, failed.id, { errorCode: 'image_failed', costUsd: 0.0005, durationMs: 1234 });
      expect(await getCreative(a.client, orgA.id, failed.id)).toMatchObject({ status: 'failed', errorCode: 'image_failed', costUsd: 0.0005, isCurrent: false });
      const retry = await generated(orgA, item, a.user.id);
      expect(retry).toMatchObject({ version: 2, status: 'ready', isCurrent: true });
      // A failed version can never become current.
      const choose = await a.client.from('content_creatives').update({ is_current: true }).eq('id', failed.id).select('id');
      expect(choose.error).toMatchObject({ code: '23514', hint: 'creative_not_ready' });
      expect((await getCreative(a.client, orgA.id, failed.id))?.isCurrent).toBe(false);
    });

    it('a generation left running by a stopped function is expired, so a new one can start', async () => {
      const item = await content(a.client, orgA);
      const stuck = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
      await admin.from('content_creatives').update({ created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() }).eq('id', stuck.id);
      await expireStaleGenerations(admin, orgA.id, item.id);
      expect(await getCreative(a.client, orgA.id, stuck.id)).toMatchObject({ status: 'failed', errorCode: 'timeout' });
      expect((await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id })).version).toBe(2);
    });

    it('deleting a draft removes its creatives with it', async () => {
      const item = await content(a.client, orgA);
      const creative = await generated(orgA, item, a.user.id);
      const removed = await a.client.from('content_items').delete().eq('id', item.id).select('id');
      expect(removed.error).toBeNull();
      expect(await getCreative(a.client, orgA.id, creative.id)).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Ready to publish (from the stored state)
  // ---------------------------------------------------------------------------

  describe('ready to publish', () => {
    async function readiness(org: Organization, item: ContentItem) {
      const { data } = await a.client.from('content_items').select('status, type, title, cta').eq('id', item.id).single();
      const current = (await listContentCreatives(a.client, org.id, item.id)).find((v) => v.isCurrent) ?? null;
      return publishingReadiness({
        contentStatus: data!.status as ContentItem['status'],
        contentFingerprint: creativeFingerprint({ format: data!.type, title: data!.title, cta: data!.cta }),
        creative: current ? { status: current.status, sourceFingerprint: current.sourceFingerprint } : null,
      });
    }

    it('approved content + approved current creative = ready; either one missing = not ready', async () => {
      const item = await content(a.client, orgA);
      const creative = await generated(orgA, item, a.user.id);
      expect((await readiness(orgA, item)).missing).toEqual(['Aprovar o conteúdo (texto)', 'Aprovar o criativo atual']);

      await approveCreative(a.client, orgA.id, creative.id);
      expect((await readiness(orgA, item)).missing).toEqual(['Aprovar o conteúdo (texto)']);

      await approveContent(a.client, orgA.id, item.id, item.updatedAt);
      expect(await readiness(orgA, item)).toMatchObject({ ready: true, missing: [] });

      await reopenCreative(a.client, orgA.id, creative.id);
      expect((await readiness(orgA, item)).missing).toEqual(['Aprovar o criativo atual']);
    });
  });
});

// -----------------------------------------------------------------------------
// HTTP: /api/creatives guards and the /content panel
// -----------------------------------------------------------------------------

describe.skipIf(!(appConfigured && secretKey))('App: creatives over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  const jarA = new CookieJar();
  const jarB = new CookieJar();

  const strategies: Record<string, string> = {};

  beforeAll(async () => {
    admin = backend();
    jpeg = await sharp({ create: { width: 64, height: 80, channels: 3, background: '#7c3aed' } }).jpeg().toBuffer();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Creatives HTTP', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Creatives HTTP', segment: 'S', city: 'C', description: 'D' });
    const member = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (member.error) throw member.error;
    strategies[orgA.id] = (await activateStrategy(a.client, orgA.id, (await createStrategyDraft(a.client, orgA.id, activeStrategyInput('Estratégia A'))).id)).id;
    strategies[orgB.id] = (await activateStrategy(b.client, orgB.id, (await createStrategyDraft(b.client, orgB.id, activeStrategyInput('Estratégia B'))).id)).id;
    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    await submitForm('/login', jarB, { email: env.b.email, password: env.b.password });
    expect(jarA.hasSession() && jarB.hasSession()).toBe(true);
    // A works in org A (cookie), B in org B.
    jarA.set('autopilot_org', orgA.id);
    jarB.set('autopilot_org', orgB.id);
  });

  afterAll(async () => {
    if (admin) {
      for (const org of [orgA, orgB].filter(Boolean)) {
        const { data: folders } = await admin.storage.from(CREATIVES_BUCKET).list(org.id, { limit: 1000 });
        for (const folder of folders ?? []) {
          const { data: files } = await admin.storage.from(CREATIVES_BUCKET).list(`${org.id}/${folder.name}`, { limit: 1000 });
          const paths = (files ?? []).map((file) => `${org.id}/${folder.name}/${file.name}`);
          if (paths.length > 0) await admin.storage.from(CREATIVES_BUCKET).remove(paths);
        }
      }
    }
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  async function draft(client: Client, org: Organization) {
    const [item] = await insertContentDrafts(client, org.id, strategies[org.id], batch([writtenDraft({ plannedDate: TODAY })]));
    return item;
  }

  const post = (jar: CookieJar, body: unknown, origin?: string) =>
    appFetch('/api/creatives', { jar, method: 'POST', body: JSON.stringify(body), origin });

  it('refuses cross-site requests, anonymous users and invalid bodies before anything else', async () => {
    expect((await post(jarA, { contentId: crypto.randomUUID() }, 'https://evil.example')).status).toBe(403);
    expect([307, 401, 403]).toContain((await post(new CookieJar(), { contentId: crypto.randomUUID() })).status);
    expect((await post(jarA, { contentId: 'not-a-uuid' })).status).toBe(400);
    expect((await post(jarA, { contentId: crypto.randomUUID(), quality: 'ultra' })).status).toBe(400);
  });

  it("answers 404 for another organization's content (never starts a generation for it)", async () => {
    const theirs = await draft(b.client, orgB);
    // A is a member of org B, but is working in org A: the content is not found there.
    const response = await post(jarA, { contentId: theirs.id });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'not_found' });
    expect(await listContentCreatives(b.client, orgB.id, theirs.id)).toEqual([]);
  });

  it('answers 409 while a generation of the content is in progress (double click)', async () => {
    const item = await draft(a.client, orgA);
    await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
    const response = await post(jarA, { contentId: item.id });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'already_generating' });
    expect((await listContentCreatives(a.client, orgA.id, item.id)).length).toBe(1);
  });

  it('refuses to recompose a version of another content', async () => {
    const item = await draft(a.client, orgA);
    const other = await draft(a.client, orgA);
    const creative = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: other.id, preset: 'feed_portrait', createdBy: a.user.id });
    const response = await post(jarA, { contentId: item.id, sourceCreativeId: creative.id });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'not_recomposable' });
  });

  it('GET /api/creatives/<id> reports the state; another organization gets 404', async () => {
    const item = await draft(a.client, orgA);
    const creative = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
    const mine = await appFetch(`/api/creatives/${creative.id}`, { jar: jarA });
    expect(await mine.json()).toMatchObject({ id: creative.id, status: 'generating', version: 1 });
    expect((await appFetch(`/api/creatives/${creative.id}`, { jar: jarB })).status).toBe(404);
    await failCreative(admin, creative.id, { errorCode: 'image_failed', durationMs: 1 });
    expect(await (await appFetch(`/api/creatives/${creative.id}`, { jar: jarA })).json()).toMatchObject({ status: 'failed', message: expect.stringMatching(/gerador de imagens/) });
  });

  it('/content shows "Sem criativo", then the image, the approval and "Pronto para publicação"', async () => {
    const item = await draft(a.client, orgA);
    let html = await (await appFetch('/content', { jar: jarA })).text();
    expect(html).toContain('Sem criativo');
    expect(html).toContain('Gerar criativo');

    const creative = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: item.id, preset: 'feed_portrait', createdBy: a.user.id });
    html = await (await appFetch('/content', { jar: jarA })).text();
    expect(html).toContain('Gerando criativo…');

    const paths = creativePaths({ organizationId: orgA.id, contentId: item.id, version: 1, id: creative.id });
    await uploadCreativeFiles(admin, paths, { bases: [jpeg], finals: [jpeg], previews: [jpeg] });
    await completeCreative(admin, creative, {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: 1024,
      height: 1280,
      byteSize: jpeg.length,
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      quality: 'medium',
      prompt: 'p',
      brief: BRIEF,
      briefVersion: 1,
      costUsd: 0.05,
      durationMs: 1,
      fallbacks: [],
      sourceFingerprint: creativeFingerprint(item),
    });
    html = await (await appFetch('/content', { jar: jarA })).text();
    expect(html).toContain('Criativo v1');
    expect(html).toMatch(/<img[^>]+src="https:\/\/[^"]+\/storage\/v1\/object\/sign\/creatives\//);
    expect(html).toContain(`id="creative-approve-${creative.id}"`);

    // Approve the creative through the page's own form (no JavaScript).
    const fields = await readFormFields('/content', jarA, `creative-approve-${creative.id}`);
    const approved = await postForm('/content', jarA, fields, {});
    expect(approved.status).toBe(200);
    expect((await getCreative(a.client, orgA.id, creative.id))?.status).toBe('approved');

    await approveContent(a.client, orgA.id, item.id, item.updatedAt);
    html = await (await appFetch('/content', { jar: jarA })).text();
    expect(html).toContain('Pronto para publicação');
    expect(html).toContain(`id="creative-reopen-${creative.id}"`);
  });

  it('a member sees the creative but gets no approval form', async () => {
    const item = await draft(b.client, orgB);
    const creative = await insertGeneratingCreative(admin, { organizationId: orgB.id, contentId: item.id, preset: 'feed_portrait', createdBy: b.user.id });
    const paths = creativePaths({ organizationId: orgB.id, contentId: item.id, version: 1, id: creative.id });
    await uploadCreativeFiles(admin, paths, { bases: [jpeg], finals: [jpeg], previews: [jpeg] });
    await completeCreative(admin, creative, {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: 1024,
      height: 1280,
      byteSize: jpeg.length,
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      quality: 'medium',
      prompt: 'p',
      brief: BRIEF,
      briefVersion: 1,
      costUsd: 0.05,
      durationMs: 1,
      fallbacks: [],
      sourceFingerprint: creativeFingerprint(item),
    });
    const memberJar = jarA.clone();
    memberJar.set('autopilot_org', orgB.id);
    const html = await (await appFetch('/content', { jar: memberJar })).text();
    expect(html).toContain('Criativo v1');
    expect(html).not.toContain(`id="creative-approve-${creative.id}"`);

    // And the approval action refuses a member even when the form is crafted.
    const ownerFields = await readFormFields('/content', jarB, `creative-approve-${creative.id}`);
    const crafted = await postForm('/content', memberJar, ownerFields, {});
    expect(crafted.status).toBe(200);
    expect((await getCreative(b.client, orgB.id, creative.id))?.status).toBe('ready');
  });
});
