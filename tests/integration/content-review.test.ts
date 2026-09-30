// Content review rules against the real Supabase project (migration 0016 on
// top of 0007/0008/0015): who edits and approves, approved content frozen,
// reopen, delete/regenerate/reschedule of drafts, the history written by the
// trigger, tenant isolation and crafted writes a UI would never send — through
// the same repository functions the app uses, as real test users.
//
// Roles: A owns org A, B is an admin of org A; B owns org B, A is a member of B.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordNotWritableError } from '@/lib/brand/repository';
import {
  approveContent,
  deleteContentDraft,
  getContentItem,
  insertContentDrafts,
  listCalendarItems,
  listContentVersions,
  loadVersionSnapshots,
  reopenContent,
  replaceContentDraft,
  rescheduleContentDraft,
  updateContentDraft,
} from '@/lib/content/repository';
import { isApprovedDeleteError, manuallyChangedFields } from '@/lib/content/review';
import type { ContentDraftEdit, ContentItem } from '@/lib/content/types';
import { filterCalendarItems } from '@/lib/calendar/view';
import { addDays } from '@/lib/content/plan';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import { activeStrategyInput, batch, TODAY, writtenDraft } from './content-fixtures';
import { anonClient, deleteOwnedOrganizations, env, signIn, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const TOMORROW = addDays(TODAY, 1);
const NEXT_WEEK = addDays(TODAY, 7);

function editOf(item: ContentItem, overrides: Partial<ContentDraftEdit> = {}): ContentDraftEdit {
  return {
    title: item.title,
    topic: item.topic ?? 'Tema',
    concept: item.concept ?? 'Ideia.',
    objective: item.objective ?? 'authority',
    pillar: item.pillar ?? 'Educação',
    serviceId: item.serviceId,
    plannedDate: item.plannedDate,
    caption: item.caption,
    script: item.script,
    cta: item.cta,
    visualBrief: item.visualBrief,
    ...overrides,
  };
}

describe.skipIf(!supabaseConfigured)('Supabase: content review, approval and calendar', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  let strategyA: string;
  let strategyB: string;

  /** One fresh draft of org A (by A) — each test works on its own piece. */
  async function draftA(overrides: Parameters<typeof writtenDraft>[0] = {}) {
    const [item] = await insertContentDrafts(a.client, orgA.id, strategyA, batch([writtenDraft({ plannedDate: TOMORROW, ...overrides })]));
    return item;
  }

  async function draftB(overrides: Parameters<typeof writtenDraft>[0] = {}) {
    const [item] = await insertContentDrafts(b.client, orgB.id, strategyB, batch([writtenDraft({ plannedDate: TOMORROW, ...overrides })]));
    return item;
  }

  async function approvedA() {
    const item = await draftA();
    return approveContent(a.client, orgA.id, item.id, item.updatedAt);
  }

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Review', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Review', segment: 'S', city: 'C', description: 'D' });
    const admin = await a.client.from('organization_members').insert({ organization_id: orgA.id, user_id: b.user.id, role: 'admin' });
    if (admin.error) throw admin.error;
    const member = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (member.error) throw member.error;
    strategyA = (await activateStrategy(a.client, orgA.id, (await createStrategyDraft(a.client, orgA.id, activeStrategyInput('Estratégia A'))).id)).id;
    strategyB = (await activateStrategy(b.client, orgB.id, (await createStrategyDraft(b.client, orgB.id, activeStrategyInput('Estratégia B'))).id)).id;
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  // ---------------------------------------------------------------------------
  // Editing drafts
  // ---------------------------------------------------------------------------

  describe('editing drafts', () => {
    it('generated content is born as a draft, with a "generated" history entry', async () => {
      const item = await draftA();
      expect(item.status).toBe('draft');
      const versions = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      expect(versions.map((v) => [v.version, v.event, v.status])).toEqual([[1, 'generated', 'draft']]);
      expect(versions[0].createdBy).toBe(a.user.id);
    });

    it('a member edits a draft of the organization', async () => {
      const item = await draftB();
      const saved = await updateContentDraft(a.client, orgB.id, item.id, editOf(item, { title: 'Editado pelo membro' }), { format: 'post' });
      expect(saved).toMatchObject({ title: 'Editado pelo membro', status: 'draft' });
      const versions = (await listContentVersions(b.client, orgB.id)).get(item.id) ?? [];
      expect(versions.at(-1)).toMatchObject({ event: 'edited', changedFields: ['title'], createdBy: a.user.id });
    });

    it('the owner and an admin edit drafts', async () => {
      const item = await draftA();
      const byOwner = await updateContentDraft(a.client, orgA.id, item.id, editOf(item, { cta: 'CTA do dono' }), { format: 'post' });
      expect(byOwner.cta).toBe('CTA do dono');
      const byAdmin = await updateContentDraft(b.client, orgA.id, item.id, editOf(byOwner, { caption: 'Legenda do admin.' }), { format: 'post' });
      expect(byAdmin.caption).toBe('Legenda do admin.');
      const versions = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      expect(versions.map((v) => [v.event, v.createdBy])).toEqual([
        ['generated', a.user.id],
        ['edited', a.user.id],
        ['edited', b.user.id],
      ]);
      expect(manuallyChangedFields(versions)).toEqual(['legenda', 'CTA']);
    });

    it('keeps what the AI wrote in the history after manual edits', async () => {
      const item = await draftA({ title: 'Título original da IA', caption: 'Legenda original da IA.' });
      await updateContentDraft(a.client, orgA.id, item.id, editOf(item, { title: 'Título da equipe' }), { format: 'post' });
      const [generated] = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      const snapshot = (await loadVersionSnapshots(a.client, orgA.id, [generated.id])).get(generated.id);
      expect(snapshot).toMatchObject({ title: 'Título original da IA', caption: 'Legenda original da IA.' });
    });
  });

  // ---------------------------------------------------------------------------
  // Approval
  // ---------------------------------------------------------------------------

  describe('approval', () => {
    it('a member cannot approve (RLS), and the draft stays a draft', async () => {
      const item = await draftB();
      await expect(approveContent(a.client, orgB.id, item.id, item.updatedAt)).rejects.toMatchObject({ code: '42501' });
      expect((await getContentItem(b.client, orgB.id, item.id))?.status).toBe('draft');
    });

    it('the owner approves: the database stamps who and when, and records it', async () => {
      const item = await draftA();
      const approved = await approveContent(a.client, orgA.id, item.id, item.updatedAt);
      expect(approved).toMatchObject({ status: 'approved', approvedBy: a.user.id });
      expect(approved.approvedAt).toBeTruthy();
      const versions = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      expect(versions.at(-1)).toMatchObject({ event: 'approved', status: 'approved', changedFields: [], createdBy: a.user.id });
    });

    it('an admin approves', async () => {
      const item = await draftA();
      expect(await approveContent(b.client, orgA.id, item.id, item.updatedAt)).toMatchObject({ status: 'approved', approvedBy: b.user.id });
    });

    it('does not approve a draft changed since the approver saw it', async () => {
      const item = await draftA();
      await updateContentDraft(a.client, orgA.id, item.id, editOf(item, { title: 'Mudou depois' }), { format: 'post' });
      await expect(approveContent(b.client, orgA.id, item.id, item.updatedAt)).rejects.toBeInstanceOf(RecordNotWritableError);
      expect((await getContentItem(a.client, orgA.id, item.id))?.status).toBe('draft');
    });
  });

  // ---------------------------------------------------------------------------
  // Approved content is frozen
  // ---------------------------------------------------------------------------

  describe('approved content is not edited directly', () => {
    it('the app functions refuse to edit, regenerate, reschedule or delete it', async () => {
      const item = await approvedA();
      await expect(updateContentDraft(a.client, orgA.id, item.id, editOf(item, { title: 'X' }), { format: 'post' })).rejects.toBeInstanceOf(
        RecordNotWritableError,
      );
      await expect(replaceContentDraft(a.client, orgA.id, item.id, writtenDraft(), { generatedAt: new Date().toISOString() })).rejects.toBeInstanceOf(
        RecordNotWritableError,
      );
      await expect(rescheduleContentDraft(a.client, orgA.id, item.id, NEXT_WEEK)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(deleteContentDraft(a.client, orgA.id, item.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ title: item.title, plannedDate: item.plannedDate, status: 'approved' });
    });

    it('the database refuses a direct edit even from the owner (frozen-content trigger)', async () => {
      const item = await approvedA();
      for (const values of [{ title: 'Editado direto' }, { caption: 'Outra legenda' }, { planned_date: NEXT_WEEK }, { pillar: 'Bastidores' }]) {
        const { error } = await a.client.from('content_items').update(values).eq('id', item.id);
        expect(error?.code).toBe('23514');
      }
      // Reopening and editing in the same write is a direct edit too.
      const { error } = await a.client.from('content_items').update({ status: 'draft', title: 'Reaberto e editado' }).eq('id', item.id);
      expect(error?.code).toBe('23514');
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ title: item.title, status: 'approved' });
    });

    it('a member cannot touch approved content at all', async () => {
      const [item] = await insertContentDrafts(b.client, orgB.id, strategyB, batch([writtenDraft({ plannedDate: TOMORROW })]));
      await approveContent(b.client, orgB.id, item.id, item.updatedAt);
      const edit = await a.client.from('content_items').update({ title: 'Membro' }).eq('id', item.id).select('id');
      expect(edit.data ?? []).toEqual([]);
      await expect(reopenContent(a.client, orgB.id, item.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      const remove = await a.client.from('content_items').delete().eq('id', item.id).select('id');
      expect(remove.data ?? []).toEqual([]);
      expect(await getContentItem(b.client, orgB.id, item.id)).toMatchObject({ title: item.title, status: 'approved' });
    });

    it('to change it, an owner/admin reopens it: approval cleared, history kept, then it is a draft again', async () => {
      const item = await approvedA();
      const reopened = await reopenContent(b.client, orgA.id, item.id);
      expect(reopened).toMatchObject({ status: 'draft', approvedBy: null, approvedAt: null });
      const edited = await updateContentDraft(a.client, orgA.id, item.id, editOf(reopened, { title: 'Nova versão' }), { format: 'post' });
      expect(edited.title).toBe('Nova versão');
      const versions = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      expect(versions.map((v) => v.event)).toEqual(['generated', 'approved', 'reopened', 'edited']);
      expect(versions.find((v) => v.event === 'reopened')?.createdBy).toBe(b.user.id);
    });
  });

  // ---------------------------------------------------------------------------
  // Approved content cannot be deleted (0017)
  // ---------------------------------------------------------------------------

  describe('approved content cannot be deleted', () => {
    it('the owner and an admin get a controlled error, and the content and its history stay', async () => {
      const item = await approvedA();
      const before = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      for (const client of [a.client, b.client]) {
        const { data, error } = await client.from('content_items').delete().eq('id', item.id).select('id');
        expect(error).toMatchObject({ code: '23514', hint: 'content_approved_not_deletable' });
        expect(isApprovedDeleteError(error)).toBe(true);
        expect(data).toBeNull();
      }
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ status: 'approved' });
      const after = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      expect(after.map((v) => v.id)).toEqual(before.map((v) => v.id));
      expect(after.map((v) => v.event)).toEqual(['generated', 'approved']);
    });

    it('a delete of several items is refused as a whole when one is approved', async () => {
      const draft = await draftA();
      const approved = await approvedA();
      const { error } = await a.client.from('content_items').delete().in('id', [draft.id, approved.id]);
      expect(isApprovedDeleteError(error)).toBe(true);
      expect(await getContentItem(a.client, orgA.id, draft.id)).not.toBeNull();
      expect(await getContentItem(a.client, orgA.id, approved.id)).not.toBeNull();
    });

    it('drafts are still deleted, including approved content reopened for review', async () => {
      const draft = await draftA();
      const { error } = await a.client.from('content_items').delete().eq('id', draft.id);
      expect(error).toBeNull();
      const approved = await approvedA();
      await reopenContent(a.client, orgA.id, approved.id);
      await deleteContentDraft(a.client, orgA.id, approved.id);
      expect(await getContentItem(a.client, orgA.id, approved.id)).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Delete, regenerate, reschedule
  // ---------------------------------------------------------------------------

  describe('delete, regenerate and reschedule drafts', () => {
    it('deletes a draft (owner and member)', async () => {
      const own = await draftA();
      await deleteContentDraft(a.client, orgA.id, own.id);
      expect(await getContentItem(a.client, orgA.id, own.id)).toBeNull();
      const ofB = await draftB();
      await deleteContentDraft(a.client, orgB.id, ofB.id);
      expect(await getContentItem(b.client, orgB.id, ofB.id)).toBeNull();
    });

    it('regenerates a draft in place and records it as the AI writing again', async () => {
      const item = await draftA({ title: 'Primeira versão' });
      await updateContentDraft(a.client, orgA.id, item.id, editOf(item, { title: 'Editado antes de regenerar' }), { format: 'post' });
      const regenerated = await replaceContentDraft(a.client, orgA.id, item.id, writtenDraft({ title: 'Versão regenerada', plannedDate: TOMORROW }), {
        generatedAt: new Date().toISOString(),
      });
      expect(regenerated).toMatchObject({ id: item.id, title: 'Versão regenerada', status: 'draft' });
      expect(regenerated.generation?.regeneratedAt).toBeTruthy();
      const versions = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      expect(versions.map((v) => v.event)).toEqual(['generated', 'edited', 'regenerated']);
      expect(manuallyChangedFields(versions)).toEqual([]);
    });

    it('moves a draft to another day, recorded as "rescheduled"', async () => {
      const item = await draftB();
      const moved = await rescheduleContentDraft(a.client, orgB.id, item.id, NEXT_WEEK);
      expect(moved.plannedDate).toBe(NEXT_WEEK);
      const versions = (await listContentVersions(b.client, orgB.id)).get(item.id) ?? [];
      expect(versions.at(-1)).toMatchObject({ event: 'rescheduled', changedFields: ['planned_date'], createdBy: a.user.id });
    });
  });

  // ---------------------------------------------------------------------------
  // Calendar data
  // ---------------------------------------------------------------------------

  describe('calendar data', () => {
    it('lists drafts and approved content by planned day, filters apply, and shows only the organization', async () => {
      const day = addDays(TODAY, 20);
      const reel = await draftA({ plannedDate: day, format: 'reel', script: 'Cena 1', title: 'Reel do calendário', pillar: 'Bastidores' });
      const post = await draftA({ plannedDate: day, title: 'Post aprovado do calendário' });
      await approveContent(a.client, orgA.id, post.id, post.updatedAt);
      await draftB({ plannedDate: day, title: 'Rascunho da B no mesmo dia' });

      const { dated } = await listCalendarItems(a.client, orgA.id, { start: day, end: day });
      expect(dated.map((item) => [item.title, item.status]).sort()).toEqual([
        ['Post aprovado do calendário', 'approved'],
        ['Reel do calendário', 'draft'],
      ]);
      const none = { format: null, pillar: null, status: null };
      expect(filterCalendarItems(dated, { ...none, status: 'approved' }).map((item) => item.id)).toEqual([post.id]);
      expect(filterCalendarItems(dated, { ...none, format: 'reel' }).map((item) => item.id)).toEqual([reel.id]);
      expect(filterCalendarItems(dated, { ...none, pillar: 'Educação' }).map((item) => item.id)).toEqual([post.id]);
    });
  });

  // ---------------------------------------------------------------------------
  // Isolation and crafted writes
  // ---------------------------------------------------------------------------

  describe('tenant isolation and crafted writes', () => {
    it("the functions never act on another organization's content through the current one", async () => {
      const item = await draftB();
      // A is owner of org A: passing B's content id with org A does nothing.
      await expect(approveContent(a.client, orgA.id, item.id, item.updatedAt)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(rescheduleContentDraft(a.client, orgA.id, item.id, NEXT_WEEK)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(deleteContentDraft(a.client, orgA.id, item.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      expect(await getContentItem(b.client, orgB.id, item.id)).toMatchObject({ status: 'draft', plannedDate: TOMORROW });
    });

    it("the history of an organization is invisible to others and to anon", async () => {
      const item = await draftA();
      // B is admin of A: sees it. Anon: nothing.
      expect((await listContentVersions(b.client, orgA.id)).get(item.id)?.length).toBe(1);
      const anon = await anonClient().from('content_item_versions').select('id').eq('content_id', item.id);
      expect(anon.data ?? []).toEqual([]);
      // A only reads B's history of org B (A is a member there), never org A's through org B.
      expect((await listContentVersions(a.client, orgB.id)).get(item.id)).toBeUndefined();
    });

    it('nobody writes the history by hand', async () => {
      const item = await draftA();
      const insert = await a.client.from('content_item_versions').insert({
        organization_id: orgA.id,
        content_id: item.id,
        version: 99,
        event: 'approved',
        status: 'approved',
        snapshot: {},
      });
      expect(insert.error?.code).toBe('42501');
      const [version] = (await listContentVersions(a.client, orgA.id)).get(item.id) ?? [];
      const update = await a.client.from('content_item_versions').update({ event: 'edited' }).eq('id', version.id);
      expect(update.error?.code).toBe('42501');
      const remove = await a.client.from('content_item_versions').delete().eq('id', version.id);
      expect(remove.error?.code).toBe('42501');
    });

    it('a member cannot self-approve nor forge the approver with a crafted write', async () => {
      const item = await draftB();
      const approve = await a.client.from('content_items').update({ status: 'approved' }).eq('id', item.id);
      expect(approve.error?.code).toBe('42501');
      const forge = await a.client.from('content_items').update({ approved_by: b.user.id, approved_at: new Date().toISOString() }).eq('id', item.id);
      expect(forge.error?.code).toBe('42501');
      const schedule = await a.client.from('content_items').update({ status: 'scheduled' }).eq('id', item.id);
      expect(schedule.error).not.toBeNull();
      expect(await getContentItem(b.client, orgB.id, item.id)).toMatchObject({ status: 'draft', approvedBy: null });
    });

    it('an owner cannot forge the approver, move content to another organization nor publish', async () => {
      const item = await approvedA();
      const forge = await a.client.from('content_items').update({ approved_by: b.user.id }).eq('id', item.id);
      expect(forge.error?.code).toBe('42501');
      const move = await a.client.from('content_items').update({ organization_id: orgB.id }).eq('id', item.id);
      expect(move.error?.code).toBe('42501');
      const publish = await a.client.from('content_items').update({ status: 'published' }).eq('id', item.id);
      expect(publish.error?.code).toBe('23514');
      expect(await getContentItem(a.client, orgA.id, item.id)).toMatchObject({ status: 'approved', approvedBy: a.user.id });
    });
  });

  // ---------------------------------------------------------------------------
  // Last: deleting the organization (removes everything the tests above use)
  // ---------------------------------------------------------------------------

  describe('deleting an organization', () => {
    it('still removes its approved content and history (cascade is not blocked by 0017)', async () => {
      const approved = await approvedA();
      const { error } = await a.client.from('organizations').delete().eq('id', orgA.id);
      expect(error).toBeNull();
      const left = await b.client.from('content_items').select('id').eq('organization_id', orgA.id);
      expect(left.data ?? []).toEqual([]);
      const history = await a.client.from('content_item_versions').select('id').eq('content_id', approved.id);
      expect(history.data ?? []).toEqual([]);
    });
  });
});
