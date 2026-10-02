// Publishing Engine against the real Supabase project (migration 0019) and the
// running app: tenant isolation of accounts, tokens and publications, who may
// do what (members read; owners/admins connect, disconnect and publish; the
// backend writes), the database trigger (approved content + current approved
// creative + connected account, same organization, supported format), one
// live publication per content (concurrency), retry reusing the container,
// final "published" and no reopening, the routes' guards and the OAuth state.
//
// No call to Meta is ever made: the app may run with placeholder Meta values
// (tests that need a configured app skip themselves otherwise), no token is
// ever usable, and a publication without a stored token fails before any
// platform call ("Conta desconectada").
//
// Roles: A owns org A; B owns org B; A is a member of org B. B has no
// membership in org A.

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approveContent, getContentItem, insertContentDrafts, reopenContent } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { approveCreative, chooseCreative, completeCreative, insertGeneratingCreative } from '@/lib/creative/repository';
import { creativePaths } from '@/lib/creative/storage';
import type { Creative, CreativeBrief } from '@/lib/creative/types';
import type { ContentItem } from '@/lib/content/types';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { decryptToken, deriveKeys, encryptToken } from '@/lib/publishing/crypto';
import { PublishingError } from '@/lib/publishing/errors';
import {
  completePublication,
  failPublication,
  getPublication,
  getSocialAccount,
  loadToken,
  reservePublication,
  saveConnectedAccount,
  savePublicationContainer,
  saveToken,
  updateAccount,
  type ReserveInput,
} from '@/lib/publishing/repository';
import { SecretToken, type SocialAccount } from '@/lib/publishing/types';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import { activeStrategyInput, batch, TODAY, writtenDraft } from './content-fixtures';
import {
  anonClient,
  appConfigured,
  appFetch,
  CookieJar,
  deleteOwnedOrganizations,
  env,
  postForm,
  readFormFields,
  redirectPath,
  signIn,
  submitForm,
  supabaseConfigured,
} from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;
type Client = SupabaseClient<Database>;

const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const configured = supabaseConfigured && Boolean(secretKey);

/** The backend's client (service role), like lib/supabase/admin.ts. Test-only. */
function backend(): Client {
  return createSupabaseClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** A throwaway key for the token tests (the app's key is never needed here). */
const TEST_KEYS = deriveKeys(Buffer.alloc(32, 3).toString('base64'))!;
const PLAINTEXT_TOKEN = 'IGAA-integration-test-token-never-shown';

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

/** Shared fixtures: content, creatives and accounts written like the app does. */
function fixtures(getAdmin: () => Client, strategies: Record<string, string>) {
  let externalCounter = 0;

  async function draft(client: Client, org: Organization, overrides: Parameters<typeof writtenDraft>[0] = {}): Promise<ContentItem> {
    const [item] = await insertContentDrafts(client, org.id, strategies[org.id], batch([writtenDraft({ plannedDate: TODAY, ...overrides })]));
    return item;
  }

  /** A finished, current creative (file paths only: nothing is downloaded in these tests). */
  async function creative(org: Organization, item: ContentItem, createdBy: string): Promise<Creative> {
    const admin = getAdmin();
    const story = item.format === 'story';
    const generating = await insertGeneratingCreative(admin, { organizationId: org.id, contentId: item.id, preset: story ? 'story' : 'feed_portrait', createdBy });
    const paths = creativePaths({ organizationId: org.id, contentId: item.id, version: generating.version, id: generating.id });
    return completeCreative(admin, generating, {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: story ? 1008 : 1024,
      height: story ? 1792 : 1280,
      byteSize: 300_000,
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      quality: 'medium',
      prompt: 'Test prompt.',
      brief: BRIEF,
      briefVersion: 1,
      costUsd: 0.01,
      durationMs: 1000,
      fallbacks: [],
      sourceFingerprint: creativeFingerprint(item),
    });
  }

  /** Approved content with its approved current creative (owner/admin client). */
  async function ready(owner: Client, org: Organization, ownerId: string, overrides: Parameters<typeof writtenDraft>[0] = {}) {
    const item = await draft(owner, org, overrides);
    const made = await creative(org, item, ownerId);
    const approvedCreative = await approveCreative(owner, org.id, made.id);
    const approved = await approveContent(owner, org.id, item.id, item.updatedAt);
    return { item: approved, creative: approvedCreative };
  }

  async function connect(org: Organization, connectedBy: string, overrides: { expiresAt?: Date | null } = {}): Promise<SocialAccount> {
    externalCounter++;
    return saveConnectedAccount(getAdmin(), {
      organizationId: org.id,
      platform: 'instagram',
      profile: { externalAccountId: `1784140000${Date.now() % 100000}${externalCounter}`, accountName: `teste.${org.name.split(' ')[1].toLowerCase()}`, accountType: 'BUSINESS' },
      permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
      expiresAt: overrides.expiresAt === undefined ? new Date(Date.now() + 50 * 86_400_000) : overrides.expiresAt,
      connectedBy,
    });
  }

  function reserveInput(org: Organization, item: ContentItem, made: Pick<Creative, 'id'>, account: Pick<SocialAccount, 'id'>, requestedBy: string): ReserveInput {
    return {
      organizationId: org.id,
      contentId: item.id,
      creativeId: made.id,
      socialAccountId: account.id,
      platform: 'instagram',
      format: item.format === 'story' ? 'story_image' : 'feed_image',
      requestedBy,
    };
  }

  return { draft, creative, ready, connect, reserveInput };
}

async function reserveError(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof PublishingError) return error.code;
    return (error as { code?: string }).code ?? 'unknown';
  }
}

// =============================================================================
// Database
// =============================================================================

describe.skipIf(!configured)('Supabase: social accounts, tokens and publications', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  const strategies: Record<string, string> = {};
  const fx = fixtures(() => admin, strategies);

  beforeAll(async () => {
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Publishing', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Publishing', segment: 'S', city: 'C', description: 'D' });
    const member = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (member.error) throw member.error;
    for (const [client, org] of [[a.client, orgA], [b.client, orgB]] as const) {
      strategies[org.id] = (await activateStrategy(client, org.id, (await createStrategyDraft(client, org.id, activeStrategyInput(`Estratégia ${org.name}`))).id)).id;
    }
  });

  afterAll(async () => {
    const ids = [orgA?.id, orgB?.id].filter(Boolean) as string[];
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
    // Deleting the organizations removed their accounts, tokens and publications (cascade).
    if (admin && ids.length > 0) {
      for (const table of ['social_accounts', 'social_account_tokens', 'publications'] as const) {
        const { count } = await admin.from(table).select('*', { count: 'exact', head: true }).in('organization_id', ids);
        expect(count).toBe(0);
      }
    }
  });

  describe('isolation and privileges', () => {
    it('members read the connection status; another organization sees nothing', async () => {
      const account = await fx.connect(orgB, b.user.id);
      // A is a member of org B: reads the status.
      expect(await getSocialAccount(a.client, orgB.id)).toMatchObject({ id: account.id, status: 'connected', accountName: account.accountName });
      // B has no membership in org A.
      const mine = await fx.connect(orgA, a.user.id);
      expect(await getSocialAccount(b.client, orgA.id)).toBeNull();
      const { data } = await b.client.from('social_accounts').select('id').eq('id', mine.id);
      expect(data).toEqual([]);
    });

    it('users never write accounts or publications and never read tokens (owners included)', async () => {
      const account = (await getSocialAccount(admin, orgA.id))!;
      await saveToken(admin, { socialAccountId: account.id, organizationId: orgA.id }, encryptToken(new SecretToken(PLAINTEXT_TOKEN), { socialAccountId: account.id, organizationId: orgA.id }, TEST_KEYS), {
        issuedAt: new Date(),
        expiresAt: null,
      });

      const insert = await a.client.from('social_accounts').insert({ organization_id: orgA.id, platform: 'instagram', external_account_id: '1', account_name: 'x' });
      expect(insert.error?.code).toBe('42501');
      const update = await a.client.from('social_accounts').update({ status: 'disconnected' }).eq('id', account.id);
      expect(update.error?.code).toBe('42501');
      const remove = await a.client.from('social_accounts').delete().eq('id', account.id);
      expect(remove.error?.code).toBe('42501');

      for (const client of [a.client, anonClient()]) {
        const tokens = await client.from('social_account_tokens').select('*');
        expect(tokens.error?.code).toBe('42501');
        expect(tokens.data).toBeNull();
      }

      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const pubInsert = await a.client.from('publications').insert({
        organization_id: orgA.id,
        content_id: item.id,
        creative_id: creative.id,
        social_account_id: account.id,
        platform: 'instagram',
        format: 'feed_image',
      });
      expect(pubInsert.error?.code).toBe('42501');
      const rpc = await a.client.rpc('reserve_publication', {
        p_organization_id: orgA.id,
        p_content_id: item.id,
        p_creative_id: creative.id,
        p_social_account_id: account.id,
        p_platform: 'instagram',
        p_format: 'feed_image',
        p_requested_by: a.user.id,
      });
      expect(rpc.error?.code).toBe('42501');
      expect((await getSocialAccount(a.client, orgA.id))?.status).toBe('connected');
    });

    it('tokens are stored encrypted and only decrypt for their own account and organization', async () => {
      const account = (await getSocialAccount(admin, orgA.id))!;
      const owner = { socialAccountId: account.id, organizationId: orgA.id };
      const stored = (await loadToken(admin, owner))!;
      expect(JSON.stringify(stored)).not.toContain(PLAINTEXT_TOKEN);
      expect(decryptToken(stored, owner, TEST_KEYS).reveal()).toBe(PLAINTEXT_TOKEN);
      expect(() => decryptToken(stored, { ...owner, organizationId: orgB.id }, TEST_KEYS)).toThrow();
      // A token row can only belong to an account of its own organization (composite FK).
      const cross = await admin.from('social_account_tokens').insert({ social_account_id: account.id, organization_id: orgB.id, ciphertext: 'AA==', iv: 'AA==', auth_tag: 'AA==' });
      expect(cross.error?.code).toMatch(/^23(503|505)$/);
    });
  });

  describe('the publication rules (trigger)', () => {
    it('needs approved content, the current approved creative and a connected account', async () => {
      const account = (await getSocialAccount(admin, orgA.id))!;

      // Draft content.
      const draftItem = await fx.draft(a.client, orgA);
      const draftCreative = await fx.creative(orgA, draftItem, a.user.id);
      await approveCreative(a.client, orgA.id, draftCreative.id);
      expect(await reserveError(reservePublication(admin, fx.reserveInput(orgA, draftItem, draftCreative, account, a.user.id)))).toBe('content_not_approved');

      // Creative not approved.
      const item = await fx.draft(a.client, orgA);
      const made = await fx.creative(orgA, item, a.user.id);
      const approvedItem = await approveContent(a.client, orgA.id, item.id, item.updatedAt);
      expect(await reserveError(reservePublication(admin, fx.reserveInput(orgA, approvedItem, made, account, a.user.id)))).toBe('creative_not_approved');

      // Approved, but no longer the current version.
      await approveCreative(a.client, orgA.id, made.id);
      const v2 = await fx.creative(orgA, approvedItem, a.user.id);
      await chooseCreative(a.client, orgA.id, v2.id);
      expect(await reserveError(reservePublication(admin, fx.reserveInput(orgA, approvedItem, made, account, a.user.id)))).toBe('creative_not_approved');

      // Reels and carousels are not published; a post is not published as a story.
      const reel = await fx.draft(a.client, orgA, { format: 'reel', script: 'Cena 1.', caption: 'Legenda.' });
      const reelCreative = await insertGeneratingCreative(admin, { organizationId: orgA.id, contentId: reel.id, preset: 'reel_cover', createdBy: a.user.id });
      expect(
        await reserveError(reservePublication(admin, { ...fx.reserveInput(orgA, reel, reelCreative, account, a.user.id), format: 'feed_image' })),
      ).toBe('content_not_approved');
      const { item: post, creative: postCreative } = await fx.ready(a.client, orgA, a.user.id);
      expect(await reserveError(reservePublication(admin, { ...fx.reserveInput(orgA, post, postCreative, account, a.user.id), format: 'story_image' }))).toBe(
        'unsupported_format',
      );
    });

    it('refuses an account that is disconnected, needs a new connection or expired', async () => {
      const { item, creative } = await fx.ready(b.client, orgB, b.user.id);
      const account = (await getSocialAccount(admin, orgB.id))!;
      const owner = { socialAccountId: account.id, organizationId: orgB.id };
      for (const update of [{ status: 'disconnected' as const }, { status: 'needs_reauth' as const }, { status: 'connected' as const, expiresAt: new Date(Date.now() - 1000) }]) {
        await updateAccount(admin, owner, update);
        expect(await reserveError(reservePublication(admin, fx.reserveInput(orgB, item, creative, account, b.user.id)))).toBe('account_disconnected');
      }
      await updateAccount(admin, owner, { status: 'connected', expiresAt: new Date(Date.now() + 86_400_000) });
      const reserved = await reservePublication(admin, fx.reserveInput(orgB, item, creative, account, b.user.id));
      expect(reserved).toMatchObject({ status: 'publishing', attempts: 1, format: 'feed_image' });
      await failPublication(admin, reserved!.id, { code: 'meta_error', message: 'x' });
    });

    it("never mixes organizations: another organization's creative, account or content is refused", async () => {
      const { item } = await fx.ready(a.client, orgA, a.user.id);
      const theirs = await fx.ready(b.client, orgB, b.user.id);
      const accountA = (await getSocialAccount(admin, orgA.id))!;
      const accountB = (await getSocialAccount(admin, orgB.id))!;
      // Creative of org B on content of org A.
      expect(await reserveError(reservePublication(admin, fx.reserveInput(orgA, item, theirs.creative, accountA, a.user.id)))).not.toBeNull();
      // Account of org B for content of org A.
      expect(await reserveError(reservePublication(admin, fx.reserveInput(orgA, item, theirs.creative, accountB, a.user.id)))).not.toBeNull();
      const { creative } = await fx.ready(a.client, orgA, a.user.id);
      expect(await reserveError(reservePublication(admin, { ...fx.reserveInput(orgA, item, creative, accountB, a.user.id) }))).not.toBeNull();
      // Content of org B under org A.
      expect(await reserveError(reservePublication(admin, { ...fx.reserveInput(orgB, theirs.item, theirs.creative, accountB, b.user.id), organizationId: orgA.id }))).not.toBeNull();
      const { count } = await admin.from('publications').select('*', { count: 'exact', head: true }).eq('content_id', item.id);
      expect(count).toBe(0);
    });
  });

  describe('idempotency', () => {
    it('concurrent reservations take the publication exactly once', async () => {
      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const account = (await getSocialAccount(admin, orgA.id))!;
      const results = await Promise.all(Array.from({ length: 6 }, () => reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id))));
      expect(results.filter(Boolean)).toHaveLength(1);
      const { count } = await admin.from('publications').select('*', { count: 'exact', head: true }).eq('content_id', item.id);
      expect(count).toBe(1);
    });

    it('a retry takes the failed publication again and keeps its container; another creative drops it', async () => {
      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const account = (await getSocialAccount(admin, orgA.id))!;
      const first = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      await savePublicationContainer(admin, first.id, '17900000000000001');
      await failPublication(admin, first.id, { code: 'timeout', message: 'Tempo limite.' });

      const retry = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      expect(retry).toMatchObject({ id: first.id, status: 'publishing', attempts: 2, containerId: '17900000000000001', lastErrorCode: null });
      await failPublication(admin, retry.id, { code: 'meta_error', message: 'x' });

      const v2 = await fx.creative(orgA, item, a.user.id);
      await chooseCreative(a.client, orgA.id, v2.id);
      await approveCreative(a.client, orgA.id, v2.id);
      const third = (await reservePublication(admin, fx.reserveInput(orgA, item, v2, account, a.user.id)))!;
      expect(third).toMatchObject({ id: first.id, attempts: 3, creativeId: v2.id, containerId: null });
      await failPublication(admin, third.id, { code: 'meta_error', message: 'x' });
    });

    it('an attempt whose lock went stale can be taken over; a running one cannot', async () => {
      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const account = (await getSocialAccount(admin, orgA.id))!;
      const first = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      expect(await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id))).toBeNull();
      const stale = await admin.from('publications').update({ locked_at: new Date(Date.now() - 11 * 60_000).toISOString() }).eq('id', first.id);
      expect(stale.error).toBeNull();
      expect(await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id))).toMatchObject({ id: first.id, attempts: 2 });
      await failPublication(admin, first.id, { code: 'timeout', message: 'x' });
    });

    it('published is final: no second publication, no change, and the content is not reopened', async () => {
      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const account = (await getSocialAccount(admin, orgA.id))!;
      const reserved = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      await savePublicationContainer(admin, reserved.id, '17900000000000002');
      const published = await completePublication(admin, reserved.id, {
        containerId: '17900000000000002',
        mediaId: '17800000000000002',
        permalink: 'https://www.instagram.com/p/TEST123/',
        accountName: account.accountName,
        externalAccountId: account.externalAccountId,
      });
      expect(published).toMatchObject({ status: 'published', mediaId: '17800000000000002', permalink: 'https://www.instagram.com/p/TEST123/' });

      expect(await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id))).toBeNull();
      const change = await admin.from('publications').update({ attempts: 9 }).eq('id', reserved.id);
      expect(change.error).toMatchObject({ code: '23514', hint: 'publication_final' });
      const reopen = await admin.from('publications').update({ status: 'failed', last_error_code: 'x' }).eq('id', reserved.id);
      expect(reopen.error?.code).toBe('23514');

      // The content stays approved: not reopened, not deleted.
      await expect(reopenContent(a.client, orgA.id, item.id)).rejects.toMatchObject({ code: '23514', hint: 'content_published_not_reopenable' });
      const remove = await a.client.from('content_items').delete().eq('id', item.id);
      expect(remove.error?.code).toBe('23514');
      expect((await getContentItem(a.client, orgA.id, item.id))?.status).toBe('approved');
      // Members read the publication.
      expect(await getPublication(a.client, orgA.id, reserved.id)).toMatchObject({ status: 'published' });
      expect(await getPublication(b.client, orgA.id, reserved.id)).toBeNull();
    });

    it('content with only a failed publication can still be reopened (and the attempt goes with it)', async () => {
      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const account = (await getSocialAccount(admin, orgA.id))!;
      const reserved = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      await failPublication(admin, reserved.id, { code: 'meta_error', message: 'x' });
      expect(await reopenContent(a.client, orgA.id, item.id)).toMatchObject({ status: 'draft' });
      // Reopened content cannot start a new attempt.
      expect(await reserveError(reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))).toBe('content_not_approved');
    });
  });
});

// =============================================================================
// App over HTTP
// =============================================================================

describe.skipIf(!(appConfigured && secretKey))('App: publishing over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  const jarA = new CookieJar();
  const jarB = new CookieJar();
  /** A working in org B, where A is a member. */
  let jarAinB = new CookieJar();
  const strategies: Record<string, string> = {};
  const fx = fixtures(() => admin, strategies);
  /** The app runs with the Meta app and the key configured (placeholders are enough: Meta is never called). */
  let appPublishing = false;

  beforeAll(async () => {
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Publishing HTTP', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Publishing HTTP', segment: 'S', city: 'C', description: 'D' });
    const member = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (member.error) throw member.error;
    for (const [client, org] of [[a.client, orgA], [b.client, orgB]] as const) {
      strategies[org.id] = (await activateStrategy(client, org.id, (await createStrategyDraft(client, org.id, activeStrategyInput(`Estratégia ${org.name}`))).id)).id;
    }
    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    await submitForm('/login', jarB, { email: env.b.email, password: env.b.password });
    expect(jarA.hasSession() && jarB.hasSession()).toBe(true);
    jarA.set('autopilot_org', orgA.id);
    jarB.set('autopilot_org', orgB.id);
    jarAinB = jarA.clone();
    jarAinB.set('autopilot_org', orgB.id);

    const probe = await appFetch('/api/social/instagram/connect', { jar: jarA.clone() });
    appPublishing = (probe.headers.get('location') ?? '').startsWith('https://www.instagram.com/oauth/authorize');
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  const publish = (jar: CookieJar | undefined, body: unknown, origin?: string) =>
    appFetch('/api/publishing/instagram', { jar, method: 'POST', body: JSON.stringify(body), origin });

  describe('POST /api/publishing/instagram', () => {
    it('refuses cross-site requests, anonymous users, members and invalid bodies', async () => {
      const { item } = await fx.ready(a.client, orgA, a.user.id);
      expect((await publish(jarA, { contentId: item.id }, 'https://evil.example')).status).toBe(403);
      expect((await publish(undefined, { contentId: item.id })).status).not.toBe(202);
      expect((await publish(jarA, { contentId: 'nope' })).status).toBe(400);

      const theirs = await fx.ready(b.client, orgB, b.user.id);
      await fx.connect(orgB, b.user.id);
      const member = await publish(jarAinB, { contentId: theirs.item.id });
      expect(member.status).toBe(403);
      expect(await member.json()).toMatchObject({ code: 'forbidden' });
      const { count } = await admin.from('publications').select('*', { count: 'exact', head: true }).in('organization_id', [orgA.id, orgB.id]);
      expect(count).toBe(0);
    });

    it("answers 404 for another organization's content", async () => {
      const theirs = await fx.ready(b.client, orgB, b.user.id);
      const response = await publish(jarA, { contentId: theirs.item.id });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'not_found' });
    });

    it('explains what is missing: no account, content not approved, creative not approved', async () => {
      // Org A has no account yet.
      const { item } = await fx.ready(a.client, orgA, a.user.id);
      expect(await (await publish(jarA, { contentId: item.id })).json()).toMatchObject({ code: 'account_disconnected', message: 'Conta desconectada. Conecte o Instagram em Configurações.' });

      await fx.connect(orgA, a.user.id);
      const draftItem = await fx.draft(a.client, orgA);
      expect(await (await publish(jarA, { contentId: draftItem.id })).json()).toMatchObject({ code: 'content_not_approved' });

      const pending = await fx.draft(a.client, orgA);
      await fx.creative(orgA, pending, a.user.id);
      await approveContent(a.client, orgA.id, pending.id, pending.updatedAt);
      const notApproved = await publish(jarA, { contentId: pending.id });
      expect(notApproved.status).toBe(409);
      expect(await notApproved.json()).toMatchObject({ code: 'creative_not_approved' });
    });

    it('refuses a second publication: in progress (double click) and already published', async () => {
      const account = (await getSocialAccount(admin, orgA.id))!;
      const running = await fx.ready(a.client, orgA, a.user.id);
      await reservePublication(admin, fx.reserveInput(orgA, running.item, running.creative, account, a.user.id));
      expect(await (await publish(jarA, { contentId: running.item.id })).json()).toMatchObject({ code: 'in_progress' });

      const done = await fx.ready(a.client, orgA, a.user.id);
      const reserved = (await reservePublication(admin, fx.reserveInput(orgA, done.item, done.creative, account, a.user.id)))!;
      await completePublication(admin, reserved.id, {
        containerId: '17900000000000009',
        mediaId: '17800000000000009',
        permalink: 'https://www.instagram.com/p/HTTP123/',
        accountName: account.accountName,
        externalAccountId: account.externalAccountId,
      });
      const again = await publish(jarA, { contentId: done.item.id });
      expect(again.status).toBe(409);
      expect(await again.json()).toMatchObject({ code: 'already_published', message: expect.stringContaining('Publicação já realizada') });

      // /content shows the result and no longer offers to reopen it.
      const html = await (await appFetch(`/content?item=${done.item.id}`, { jar: jarA })).text();
      expect(html).toContain('Publicado no Instagram');
      expect(html).toContain('href="https://www.instagram.com/p/HTTP123/"');
      expect(html).toContain('Abrir publicação');
      expect(html).not.toContain(`content-reopen-${done.item.id}`);

      // A crafted reopen of the published content is refused.
      const other = await fx.ready(a.client, orgA, a.user.id);
      const hidden = (await readFormFields(`/content?item=${other.item.id}`, jarA, `content-reopen-${other.item.id}`)).filter(([name]) => name !== 'content_id');
      const crafted = await postForm('/content', jarA, hidden, { content_id: done.item.id });
      expect(await crafted.text()).toContain('já foi publicado');
      expect((await getContentItem(a.client, orgA.id, done.item.id))?.status).toBe('approved');
    });

    it('publishes in the background and records the failure without calling Meta (no stored token); retry reuses the row', async (ctx) => {
      if (!appPublishing) ctx.skip();
      const { item } = await fx.ready(a.client, orgA, a.user.id);
      const response = await publish(jarA, { contentId: item.id });
      expect(response.status).toBe(202);
      const { publication } = (await response.json()) as { publication: { id: string; status: string } };
      expect(publication.status).toBe('publishing');

      type State = { status: string; message: string | null; attempts: number };
      let state: State | null = null;
      for (let i = 0; i < 30; i++) {
        const read = await appFetch(`/api/publishing/${publication.id}`, { jar: jarA });
        const current: State = ((await read.json()) as { publication: State }).publication;
        state = current;
        if (current.status !== 'publishing') break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(state).toMatchObject({ status: 'failed', message: 'Conta desconectada. Conecte o Instagram em Configurações.', attempts: 1 });

      // Another organization cannot read it.
      expect((await appFetch(`/api/publishing/${publication.id}`, { jar: jarB })).status).toBe(404);

      const retry = await publish(jarA, { contentId: item.id });
      expect(retry.status).toBe(202);
      expect(((await retry.json()) as { publication: { id: string; attempts: number } }).publication).toMatchObject({ id: publication.id, attempts: 2 });
    });
  });

  describe('/settings and the connection', () => {
    it('members see the status but cannot connect, verify or disconnect', async () => {
      const account = (await getSocialAccount(admin, orgB.id)) ?? (await fx.connect(orgB, b.user.id));
      const owner = { socialAccountId: account.id, organizationId: orgB.id };
      await saveToken(admin, owner, encryptToken(new SecretToken(PLAINTEXT_TOKEN), owner, TEST_KEYS), { issuedAt: new Date(), expiresAt: null });
      const stored = (await loadToken(admin, owner))!;

      const memberHtml = await (await appFetch('/settings', { jar: jarAinB })).text();
      expect(memberHtml).toContain('Redes sociais');
      expect(memberHtml).toContain(`@${account.accountName}`);
      expect(memberHtml).toContain('Conectado');
      expect(memberHtml).not.toContain('id="instagram-disconnect-form"');
      expect(memberHtml).not.toContain('/api/social/instagram/connect');

      // The owner's page has the forms; neither page carries the token.
      const ownerHtml = await (await appFetch('/settings', { jar: jarB })).text();
      expect(ownerHtml).toContain('id="instagram-disconnect-form"');
      for (const html of [memberHtml, ownerHtml]) {
        expect(html).not.toContain(PLAINTEXT_TOKEN);
        expect(html).not.toContain(stored.ciphertext);
        expect(html).not.toContain('access_token');
      }

      // A member replaying the owner's disconnect form changes nothing.
      const fields = await readFormFields('/settings', jarB, 'instagram-disconnect-form');
      const crafted = await postForm('/settings', jarAinB, fields, {});
      expect(await crafted.text()).toContain('Somente proprietários e administradores');
      expect((await getSocialAccount(admin, orgB.id))?.status).toBe('connected');
      expect(await loadToken(admin, owner)).not.toBeNull();

      // Members cannot start a connection either.
      const connect = await appFetch('/api/social/instagram/connect', { jar: jarAinB });
      expect(redirectPath(connect)).toBe('/settings?instagram=forbidden');
    });

    it('the owner disconnects: the token is deleted, the account stays for the history', async () => {
      const account = (await getSocialAccount(admin, orgB.id))!;
      const response = await submitForm('/settings', jarB, {}, 'instagram-disconnect-form');
      expect(await response.text()).toContain('Instagram desconectado');
      expect(await getSocialAccount(admin, orgB.id)).toMatchObject({ id: account.id, status: 'disconnected' });
      expect(await loadToken(admin, { socialAccountId: account.id, organizationId: orgB.id })).toBeNull();
      const html = await (await appFetch('/settings', { jar: jarB })).text();
      expect(html).toContain('Não conectado');
    });

    it('JSON answers never carry tokens or internal ids of the platform', async () => {
      const account = (await getSocialAccount(admin, orgA.id))!;
      const { item, creative } = await fx.ready(a.client, orgA, a.user.id);
      const reserved = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      await savePublicationContainer(admin, reserved.id, '17900000000000077');
      const body = await (await appFetch(`/api/publishing/${reserved.id}`, { jar: jarA })).text();
      expect(body).toContain('"stage":"publishing"');
      expect(body).not.toContain('17900000000000077');
      expect(body).not.toMatch(/token|ciphertext|secret/i);
      await failPublication(admin, reserved.id, { code: 'meta_error', message: 'x' });
    });
  });

  describe('OAuth state', () => {
    it('refuses a callback this browser did not start, and a connection started from another site', async () => {
      expect(redirectPath(await appFetch('/api/social/instagram/callback?code=AQBcode000000&state=forged', { jar: jarA }))).toBe(
        '/settings?instagram=oauth_state_invalid',
      );
      const crossSite = await fetch(`${env.appUrl}/api/social/instagram/connect`, {
        headers: { cookie: jarA.header(), 'sec-fetch-site': 'cross-site' },
        redirect: 'manual',
      });
      expect(redirectPath(crossSite)).toBe('/settings?instagram=oauth_state_invalid');
    });

    it('binds the state to the user and organization, and uses it once', async (ctx) => {
      if (!appPublishing) ctx.skip();
      const start = jarA.clone();
      const connect = await appFetch('/api/social/instagram/connect', { jar: start });
      const authorize = new URL(connect.headers.get('location')!);
      expect(authorize.origin + authorize.pathname).toBe('https://www.instagram.com/oauth/authorize');
      expect(authorize.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_content_publish');
      expect(authorize.searchParams.get('redirect_uri')).toMatch(/\/api\/social\/instagram\/callback$/);
      const state = authorize.searchParams.get('state')!;
      const cookie = connect.headers.getSetCookie().find((header) => header.startsWith('autopilot_ig_oauth='))!;
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=lax/i);
      expect(cookie).toMatch(/Path=\/api\/social\/instagram\/callback/);
      const cookieValue = cookie.split(';')[0].slice('autopilot_ig_oauth='.length);

      // Wrong state with the right cookie.
      const wrong = start.clone();
      expect(redirectPath(await appFetch(`/api/social/instagram/callback?code=AQBcode000000&state=${state}x`, { jar: wrong }))).toBe(
        '/settings?instagram=oauth_state_invalid',
      );

      // Right state and cookie, but another signed-in user (B) brings them back.
      const other = jarB.clone();
      other.set('autopilot_ig_oauth', cookieValue);
      expect(redirectPath(await appFetch(`/api/social/instagram/callback?code=AQBcode000000&state=${state}`, { jar: other }))).toBe(
        '/settings?instagram=oauth_state_invalid',
      );

      // The user cancelled on Instagram: the real state, no code (no call to Meta).
      const denied = await appFetch(`/api/social/instagram/callback?error=access_denied&error_reason=user_denied&state=${state}`, { jar: start });
      expect(redirectPath(denied)).toBe('/settings?instagram=oauth_denied');
      // Single use: the cookie was cleared.
      expect(start.names()).not.toContain('autopilot_ig_oauth');
      expect(redirectPath(await appFetch(`/api/social/instagram/callback?error=access_denied&state=${state}`, { jar: start }))).toBe(
        '/settings?instagram=oauth_state_invalid',
      );

      const page = await (await appFetch('/settings?instagram=oauth_denied', { jar: jarA })).text();
      expect(page).toContain('A conexão foi cancelada no Instagram.');
    });
  });
});
