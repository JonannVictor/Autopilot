// Settings and Content Engine rules against the real Supabase project
// (migrations 0014/0015 on top of 0004/0007): weekly frequency (owner/admin
// write, shape CHECK), content born as draft, users never publish, tenant-safe
// service link, size CHECKs, draft edit/regenerate/delete, members working on
// drafts, tenant isolation — through the same repository functions the app
// uses, as real test users.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadBrandContext } from '@/lib/brand/context';
import { createService, RecordNotWritableError, updateBrandProfile, EMPTY_BRAND_PROFILE } from '@/lib/brand/repository';
import { loadContentInputs } from '@/lib/content/inputs';
import {
  deleteContentDraft,
  getContentItem,
  insertContentDrafts,
  listContentItems,
  replaceContentDraft,
  updateContentDraft,
} from '@/lib/content/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { getOrganizationSettings, updatePostingFrequency } from '@/lib/settings/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import { activeStrategyInput, batch, TODAY, writtenDraft } from './content-fixtures';
import { anonClient, deleteOwnedOrganizations, env, signIn, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const edit = {
  title: 'Título editado',
  topic: 'Tema editado',
  concept: 'Ideia editada.',
  objective: 'engagement' as const,
  pillar: 'Bastidores',
  serviceId: null,
  plannedDate: TODAY,
  caption: 'Legenda editada.',
  script: null,
  cta: null,
  visualBrief: null,
};

describe.skipIf(!supabaseConfigured)('Supabase: Settings and Content Engine', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  let strategyA: string;
  let strategyB: string;
  let activeServiceA: string;
  let serviceB: string;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Content', segment: 'Estética', city: 'Recife', description: 'Clínica de estética.' });
    orgB = await createOrganization(b.client, { name: 'Org B Content', segment: 'S', city: 'C', description: 'D' });
    // A is a plain member of B's organization.
    const membership = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (membership.error) throw membership.error;

    await updateBrandProfile(a.client, orgA.id, { ...EMPTY_BRAND_PROFILE, audience: 'Mulheres de 30 a 50 anos.' });
    activeServiceA = (await createService(a.client, orgA.id, { name: 'Limpeza de pele', description: null, price: 150, active: true })).id;
    await createService(a.client, orgA.id, { name: 'Depilação a laser', description: null, price: null, active: false });
    serviceB = (await createService(b.client, orgB.id, { name: 'Serviço da B', description: null, price: null, active: true })).id;

    strategyA = (await activateStrategy(a.client, orgA.id, (await createStrategyDraft(a.client, orgA.id, activeStrategyInput('Estratégia A'))).id)).id;
    strategyB = (await activateStrategy(b.client, orgB.id, (await createStrategyDraft(b.client, orgB.id, activeStrategyInput('Estratégia B'))).id)).id;
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  describe('weekly frequency (organization_settings)', () => {
    it('starts with the defaults and saves what the owner configures', async () => {
      expect((await getOrganizationSettings(a.client, orgA.id)).postingFrequency).toEqual({ posts: 3, stories: 4, reels: 1 });
      const saved = await updatePostingFrequency(a.client, orgA.id, { posts: 5, stories: 2, reels: 2 });
      expect(saved.postingFrequency).toEqual({ posts: 5, stories: 2, reels: 2 });
      expect(saved.updatedAt).toBeTruthy();
    });

    it('is what the engines receive in the Brand Context', async () => {
      const context = await loadBrandContext(a.client, orgA.id);
      expect(context?.settings.postingFrequency).toEqual({ posts: 5, stories: 2, reels: 2 });
    });

    it('the database rejects values out of shape or beyond the limits', async () => {
      for (const posting_frequency of [
        { posts: 8, stories: 2, reels: 2 },
        { posts: 1, stories: 15, reels: 0 },
        { posts: 0, stories: 0, reels: 0 },
        { posts: -1, stories: 2, reels: 2 },
        { posts: 1.5, stories: 2, reels: 2 },
        { posts: '3', stories: 2, reels: 2 },
        { posts: 3, stories: 2 },
        { posts: 3, stories: 2, reels: 1, carousels: 1 },
      ]) {
        const { error } = await a.client.from('organization_settings').update({ posting_frequency }).eq('organization_id', orgA.id);
        expect(error?.code, JSON.stringify(posting_frequency)).toBe('23514');
      }
      expect((await getOrganizationSettings(a.client, orgA.id)).postingFrequency).toEqual({ posts: 5, stories: 2, reels: 2 });
    });

    it('a member reads the settings but cannot change them', async () => {
      expect((await getOrganizationSettings(a.client, orgB.id)).postingFrequency).toEqual({ posts: 3, stories: 4, reels: 1 });
      await expect(updatePostingFrequency(a.client, orgB.id, { posts: 7, stories: 7, reels: 7 })).rejects.toBeInstanceOf(RecordNotWritableError);
      expect((await getOrganizationSettings(b.client, orgB.id)).postingFrequency).toEqual({ posts: 3, stories: 4, reels: 1 });
    });

    it("another organization cannot read nor change A's settings", async () => {
      const read = await b.client.from('organization_settings').select('posting_frequency').eq('organization_id', orgA.id);
      expect(read.data).toEqual([]);
      await expect(updatePostingFrequency(b.client, orgA.id, { posts: 1, stories: 1, reels: 1 })).rejects.toBeInstanceOf(RecordNotWritableError);
      expect((await getOrganizationSettings(a.client, orgA.id)).postingFrequency).toEqual({ posts: 5, stories: 2, reels: 2 });
    });
  });

  // ---------------------------------------------------------------------------
  // Content
  // ---------------------------------------------------------------------------

  describe('generated content is saved as drafts', () => {
    it('inserts drafts linked to the active strategy and to active services', async () => {
      const [item] = await insertContentDrafts(a.client, orgA.id, strategyA, batch([writtenDraft({ serviceId: activeServiceA, format: 'reel', script: 'Cena 1: oi' })]));
      expect(item).toMatchObject({ status: 'draft', strategyId: strategyA, serviceId: activeServiceA, format: 'reel', pillar: 'Educação', objective: 'authority' });
      expect(item.generation).toMatchObject({ source: 'ai', provider: 'openai', editedAt: null, regeneratedAt: null });
      const row = await a.client.from('content_items').select('created_by, platform').eq('id', item.id).single();
      expect(row.data).toEqual({ created_by: a.user.id, platform: 'instagram' });
    });

    it('new content always starts as a draft, even for owners', async () => {
      for (const status of ['review', 'approved', 'scheduled', 'published']) {
        const { error } = await a.client.from('content_items').insert({
          organization_id: orgA.id,
          type: 'post',
          title: `Nasce ${status}`,
          status,
          scheduled_at: new Date().toISOString(),
          published_at: new Date().toISOString(),
        });
        expect(error, status).not.toBeNull();
      }
      expect((await listContentItems(a.client, orgA.id)).every((item) => item.status === 'draft')).toBe(true);
    });

    it('users never publish (not even an approved piece)', async () => {
      const [item] = await insertContentDrafts(a.client, orgA.id, strategyA, batch([writtenDraft()]));
      const approved = await a.client.from('content_items').update({ status: 'approved' }).eq('id', item.id).select('status, approved_by').single();
      expect(approved.data).toEqual({ status: 'approved', approved_by: a.user.id });

      const publish = await a.client.from('content_items').update({ status: 'published', published_at: new Date().toISOString() }).eq('id', item.id);
      expect(publish.error?.code).toBe('42501'); // published_at is not writable by users
      const statusOnly = await a.client.from('content_items').update({ status: 'published' }).eq('id', item.id);
      expect(statusOnly.error?.code).toBe('23514');
      expect((await getContentItem(a.client, orgA.id, item.id))?.status).toBe('approved');
    });

    it("cannot link a piece to another organization's service", async () => {
      const { error } = await a.client
        .from('content_items')
        .insert({ organization_id: orgA.id, type: 'post', title: 'Serviço alheio', service_id: serviceB });
      expect(error?.code).toBe('23503');
    });

    it('enforces the size limits and the objective values', async () => {
      const base = { organization_id: orgA.id, type: 'post' };
      const cases = [
        { ...base, title: 'x'.repeat(201) },
        { ...base, title: '   ' },
        { ...base, title: 'ok', caption: 'x'.repeat(2201) },
        { ...base, title: 'ok', script: 'x'.repeat(4001) },
        { ...base, title: 'ok', objective: 'vendas' },
        { ...base, title: 'ok', content_hash: 'not-a-hash' },
      ];
      for (const values of cases) {
        const { error } = await a.client.from('content_items').insert(values);
        expect(error?.code, JSON.stringify(values).slice(0, 80)).toBe('23514');
      }
    });
  });

  describe('drafts: edit, regenerate, delete', () => {
    let draftId: string;
    let approvedId: string;

    beforeAll(async () => {
      const items = await insertContentDrafts(a.client, orgA.id, strategyA, batch([writtenDraft(), writtenDraft()]));
      draftId = items[0].id;
      approvedId = items[1].id;
      const approve = await a.client.from('content_items').update({ status: 'approved' }).eq('id', approvedId);
      if (approve.error) throw approve.error;
    });

    it('edits a draft, recording the edit and a new fingerprint', async () => {
      const before = await getContentItem(a.client, orgA.id, draftId);
      const updated = await updateContentDraft(a.client, orgA.id, draftId, { ...edit, serviceId: activeServiceA }, { format: 'post' });
      expect(updated).toMatchObject({ title: 'Título editado', pillar: 'Bastidores', objective: 'engagement', serviceId: activeServiceA, status: 'draft' });
      expect(updated.generation?.editedAt).toBeTruthy();
      expect(updated.generation?.batchId).toBe(before?.generation?.batchId);
      const hash = await a.client.from('content_items').select('content_hash').eq('id', draftId).single();
      expect(hash.data?.content_hash).toMatch(/^[0-9a-f]{32}$/);
    });

    it('regenerates a draft in place, keeping its batch and slot', async () => {
      const before = (await getContentItem(a.client, orgA.id, draftId))!;
      const replaced = await replaceContentDraft(
        a.client,
        orgA.id,
        draftId,
        writtenDraft({ title: 'Versão regenerada', pillar: before.pillar!, plannedDate: before.plannedDate!, slot: 99 }),
        { generatedAt: new Date().toISOString() },
      );
      expect(replaced).toMatchObject({ id: draftId, title: 'Versão regenerada', status: 'draft' });
      expect(replaced.generation).toMatchObject({ batchId: before.generation?.batchId, slot: before.generation?.slot, editedAt: null });
      expect(replaced.generation?.regeneratedAt).toBeTruthy();
    });

    it('never edits, regenerates or deletes what is no longer a draft', async () => {
      await expect(updateContentDraft(a.client, orgA.id, approvedId, edit, { format: 'post' })).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(replaceContentDraft(a.client, orgA.id, approvedId, writtenDraft(), { generatedAt: new Date().toISOString() })).rejects.toBeInstanceOf(
        RecordNotWritableError,
      );
      await expect(deleteContentDraft(a.client, orgA.id, approvedId)).rejects.toBeInstanceOf(RecordNotWritableError);
      expect((await getContentItem(a.client, orgA.id, approvedId))?.status).toBe('approved');
    });

    it('deletes a draft', async () => {
      await deleteContentDraft(a.client, orgA.id, draftId);
      expect(await getContentItem(a.client, orgA.id, draftId)).toBeNull();
      await expect(deleteContentDraft(a.client, orgA.id, draftId)).rejects.toBeInstanceOf(RecordNotWritableError);
    });
  });

  describe('members and other organizations', () => {
    let draftB: string;
    let approvedB: string;
    let draftA: string;

    beforeAll(async () => {
      const items = await insertContentDrafts(b.client, orgB.id, strategyB, batch([writtenDraft({ title: 'Conteúdo secreto da B' }), writtenDraft()]));
      draftB = items[0].id;
      approvedB = items[1].id;
      const approve = await b.client.from('content_items').update({ status: 'approved' }).eq('id', approvedB);
      if (approve.error) throw approve.error;
      draftA = (await insertContentDrafts(a.client, orgA.id, strategyA, batch([writtenDraft({ title: 'Rascunho da A' })])))[0].id;
    });

    it('a member creates, edits and deletes drafts of the organization', async () => {
      const [mine] = await insertContentDrafts(a.client, orgB.id, strategyB, batch([writtenDraft({ title: 'Do membro' })]));
      expect(mine.status).toBe('draft');
      const updated = await updateContentDraft(a.client, orgB.id, draftB, edit, { format: 'post' });
      expect(updated.title).toBe('Título editado');
      await deleteContentDraft(a.client, orgB.id, mine.id);
    });

    it('a member cannot touch content an owner approved', async () => {
      await expect(updateContentDraft(a.client, orgB.id, approvedB, edit, { format: 'post' })).rejects.toBeInstanceOf(RecordNotWritableError);
      const direct = await a.client.from('content_items').update({ title: 'Mudança do membro' }).eq('id', approvedB).select('id');
      expect(direct.data).toEqual([]);
      const remove = await a.client.from('content_items').delete().eq('id', approvedB).select('id');
      expect(remove.data).toEqual([]);
    });

    it("another organization sees nothing of A's content and cannot write it", async () => {
      expect(await listContentItems(b.client, orgA.id)).toEqual([]);
      expect(await getContentItem(b.client, orgA.id, draftA)).toBeNull();
      await expect(updateContentDraft(b.client, orgA.id, draftA, edit, { format: 'post' })).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(deleteContentDraft(b.client, orgA.id, draftA)).rejects.toBeInstanceOf(RecordNotWritableError);
      // Nor through its own organization id.
      await expect(updateContentDraft(b.client, orgB.id, draftA, edit, { format: 'post' })).rejects.toBeInstanceOf(RecordNotWritableError);
      const insert = await b.client.from('content_items').insert({ organization_id: orgA.id, type: 'post', title: 'Invasão' });
      expect(insert.error?.code).toBe('42501');
      expect((await getContentItem(a.client, orgA.id, draftA))?.title).toBe('Rascunho da A');
    });

    it("the owner of A, also member of B, cannot move A's draft through B", async () => {
      await expect(updateContentDraft(a.client, orgB.id, draftA, edit, { format: 'post' })).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(deleteContentDraft(a.client, orgB.id, draftA)).rejects.toBeInstanceOf(RecordNotWritableError);
    });

    it('the engine inputs only contain the organization asked for', async () => {
      const inputsA = await loadContentInputs(a.client, orgA.id);
      if (!inputsA.ok) throw new Error('expected inputs for A');
      expect(inputsA.strategy.id).toBe(strategyA);
      expect(inputsA.inactiveServices).toEqual(['Depilação a laser']);
      expect(inputsA.context.services.map((service) => service.name)).toEqual(['Limpeza de pele']);
      expect(inputsA.history.some((entry) => entry.title === 'Conteúdo secreto da B')).toBe(false);
      expect(inputsA.history.some((entry) => entry.title === 'Rascunho da A')).toBe(true);

      const inputsB = await loadContentInputs(a.client, orgB.id);
      if (!inputsB.ok) throw new Error('expected inputs for B');
      expect(inputsB.strategy.id).toBe(strategyB);
      expect(inputsB.history.some((entry) => entry.title === 'Rascunho da A')).toBe(false);
    });

    it('anon has no access', async () => {
      const anon = anonClient();
      expect((await anon.from('content_items').select('id')).data ?? []).toEqual([]);
      expect((await anon.from('organization_settings').select('organization_id')).data ?? []).toEqual([]);
      const insert = await anon.from('content_items').insert({ organization_id: orgA.id, type: 'post', title: 'anon' });
      expect(insert.error).not.toBeNull();
    });
  });
});
