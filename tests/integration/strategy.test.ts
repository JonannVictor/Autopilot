// Strategy Engine rules against the real Supabase project (migration 0013):
// owner/admin writes, versions assigned by the database, the draft → active →
// archived lifecycle, atomic activation, tenant isolation and size limits —
// through the same repository functions the app uses, as real test users.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import type { GeneratedStrategy } from '@/lib/strategy/engine';
import {
  activateStrategy,
  createStrategyDraft,
  discardStrategyDraft,
  getActiveStrategy,
  getLatestDraft,
  listStrategies,
  updateStrategyDraft,
} from '@/lib/strategy/repository';
import { anonClient, deleteOwnedOrganizations, env, signIn, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

function generated(objective: string): GeneratedStrategy {
  return {
    plan: {
      objective,
      summary: 'Resumo de teste.',
      pillars: [
        { name: 'Educação', description: 'Dúvidas.', percentage: 40, topics: ['Tema 1'], services: [] },
        { name: 'Bastidores', description: '', percentage: 30, topics: [], services: [] },
        { name: 'Conversão', description: '', percentage: 30, topics: [], services: [] },
      ],
      formats: {
        post: { share: 38, purpose: 'Feed' },
        story: { share: 50, purpose: 'Stories' },
        reel: { share: 12, purpose: 'Reels' },
      },
      frequency: { posts: 3, stories: 4, reels: 1 },
    },
    periodStart: '2026-09-29',
    periodEnd: '2026-10-26',
    generation: {
      source: 'ai',
      task: 'marketing_strategy',
      provider: 'anthropic',
      model: 'claude-opus-5',
      generatedAt: '2026-09-29T12:00:00.000Z',
      brandCompleteness: 80,
      warnings: [],
      editedAt: null,
    },
  };
}

const edit = {
  objective: 'Objetivo editado',
  summary: 'Resumo editado.',
  pillars: [
    { name: 'Um', description: '', percentage: 50, topics: ['a'], services: [] },
    { name: 'Dois', description: '', percentage: 25, topics: [], services: [] },
    { name: 'Três', description: '', percentage: 25, topics: [], services: [] },
  ],
  formatPurposes: { post: 'Feed editado', story: 'Stories editado', reel: '' },
};

describe.skipIf(!supabaseConfigured)('Supabase: Strategy Engine', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Strategy', segment: 'S', city: 'C', description: 'D' });
    orgB = await createOrganization(b.client, { name: 'Org B Strategy', segment: 'S', city: 'C', description: 'D' });
    // A is a plain member of B's organization.
    const membership = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (membership.error) throw membership.error;
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('owner: drafts, versions and activation', () => {
    it('saves a generated strategy as draft version 1', async () => {
      const draft = await createStrategyDraft(a.client, orgA.id, generated('Primeira'));
      expect(draft).toMatchObject({ version: 1, status: 'draft', objective: 'Primeira', periodStart: '2026-09-29' });
      expect(draft.pillars).toHaveLength(3);
      expect(draft.generation).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5', editedAt: null });

      const row = await a.client.from('content_strategies').select('created_by').eq('id', draft.id).single();
      expect(row.data?.created_by).toBe(a.user.id);
    });

    it('a new draft gets the next version and archives the previous draft', async () => {
      const second = await createStrategyDraft(a.client, orgA.id, generated('Segunda'));
      expect(second.version).toBe(2);
      const all = await listStrategies(a.client, orgA.id);
      expect(all.map((strategy) => [strategy.version, strategy.status])).toEqual([
        [2, 'draft'],
        [1, 'archived'],
      ]);
      expect((await getLatestDraft(a.client, orgA.id))?.id).toBe(second.id);
    });

    it('ignores a version sent by the client', async () => {
      const { data, error } = await a.client
        .from('content_strategies')
        .insert({ organization_id: orgA.id, objective: 'Versão forçada', version: 99 })
        .select('version')
        .single();
      expect(error).toBeNull();
      expect(data?.version).toBe(3);
      await a.client.from('content_strategies').delete().eq('organization_id', orgA.id).eq('version', 3);
    });

    it('edits a draft, keeping the format shares from the frequency', async () => {
      const draft = (await getLatestDraft(a.client, orgA.id))!;
      const updated = await updateStrategyDraft(a.client, orgA.id, draft.id, edit);
      expect(updated.objective).toBe('Objetivo editado');
      expect(updated.pillars.map((pillar) => pillar.percentage)).toEqual([50, 25, 25]);
      expect(updated.formats).toEqual({
        post: { share: 38, purpose: 'Feed editado' },
        story: { share: 50, purpose: 'Stories editado' },
        reel: { share: 12, purpose: '' },
      });
      expect(updated.generation?.editedAt).toBeTruthy();
      expect(updated.generation?.model).toBe('claude-opus-5');
    });

    it('activates a draft, and a later activation archives the previous active one', async () => {
      const draft = (await getLatestDraft(a.client, orgA.id))!;
      const active = await activateStrategy(a.client, orgA.id, draft.id);
      expect(active).toMatchObject({ id: draft.id, status: 'active' });
      expect((await getActiveStrategy(a.client, orgA.id))?.id).toBe(draft.id);

      const next = await createStrategyDraft(a.client, orgA.id, generated('Quarta'));
      await activateStrategy(a.client, orgA.id, next.id);
      const all = await listStrategies(a.client, orgA.id);
      expect(all.filter((strategy) => strategy.status === 'active').map((strategy) => strategy.id)).toEqual([next.id]);
      expect(all.find((strategy) => strategy.id === draft.id)?.status).toBe('archived');
    });

    it('refuses to activate something that is not a draft', async () => {
      const active = (await getActiveStrategy(a.client, orgA.id))!;
      await expect(activateStrategy(a.client, orgA.id, active.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      const direct = await a.client.rpc('activate_content_strategy', { p_strategy_id: active.id });
      expect(direct.error?.code).toBe('23514');
    });

    it('discards a draft into the history', async () => {
      const draft = await createStrategyDraft(a.client, orgA.id, generated('Descartável'));
      await discardStrategyDraft(a.client, orgA.id, draft.id);
      expect(await getLatestDraft(a.client, orgA.id)).toBeNull();
      await expect(discardStrategyDraft(a.client, orgA.id, draft.id)).rejects.toBeInstanceOf(RecordNotWritableError);
    });
  });

  describe('lifecycle enforced by the database', () => {
    it('new strategies start as drafts', async () => {
      const { error } = await a.client.from('content_strategies').insert({ organization_id: orgA.id, objective: 'Já ativa', status: 'active' });
      expect(error?.code).toBe('23514');
    });

    it('an active strategy cannot be edited nor go back to draft', async () => {
      const active = (await getActiveStrategy(a.client, orgA.id))!;
      const edited = await a.client.from('content_strategies').update({ objective: 'Mudança silenciosa' }).eq('id', active.id);
      expect(edited.error?.code).toBe('23514');
      const back = await a.client.from('content_strategies').update({ status: 'draft' }).eq('id', active.id);
      expect(back.error?.code).toBe('23514');
      await expect(updateStrategyDraft(a.client, orgA.id, active.id, edit)).rejects.toBeInstanceOf(RecordNotWritableError);
    });

    it('archived strategies are final', async () => {
      const archived = (await listStrategies(a.client, orgA.id)).find((strategy) => strategy.status === 'archived')!;
      const revived = await a.client.from('content_strategies').update({ status: 'draft' }).eq('id', archived.id);
      expect(revived.error?.code).toBe('23514');
    });

    it('enforces the size limits', async () => {
      const draft = await createStrategyDraft(a.client, orgA.id, generated('Limites'));
      const long = await a.client.from('content_strategies').update({ objective: 'x'.repeat(301) }).eq('id', draft.id);
      expect(long.error?.code).toBe('23514');
      const many = await a.client
        .from('content_strategies')
        .update({ pillars: Array.from({ length: 9 }, (_, i) => ({ name: `P${i}` })) })
        .eq('id', draft.id);
      expect(many.error?.code).toBe('23514');
      await discardStrategyDraft(a.client, orgA.id, draft.id);
    });
  });

  describe('members and other organizations', () => {
    let draftB: string;

    beforeAll(async () => {
      draftB = (await createStrategyDraft(b.client, orgB.id, generated('Estratégia secreta da Org B'))).id;
    });

    it('a member reads the strategies of the organization', async () => {
      const visible = await listStrategies(a.client, orgB.id);
      expect(visible.map((strategy) => strategy.id)).toEqual([draftB]);
    });

    it('a member cannot create, edit, discard nor activate', async () => {
      const insert = await a.client.from('content_strategies').insert({ organization_id: orgB.id, objective: 'Do membro' });
      expect(insert.error?.code).toBe('42501');
      await expect(updateStrategyDraft(a.client, orgB.id, draftB, edit)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(discardStrategyDraft(a.client, orgB.id, draftB)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(activateStrategy(a.client, orgB.id, draftB)).rejects.toBeInstanceOf(RecordNotWritableError);
      const direct = await a.client.rpc('activate_content_strategy', { p_strategy_id: draftB });
      expect(direct.error?.code).toBe('P0002');
      expect((await getLatestDraft(b.client, orgB.id))?.objective).toBe('Estratégia secreta da Org B');
    });

    it('another organization sees nothing and cannot activate', async () => {
      expect(await listStrategies(b.client, orgA.id)).toEqual([]);
      const draftA = await createStrategyDraft(a.client, orgA.id, generated('Rascunho da Org A'));
      await expect(activateStrategy(b.client, orgB.id, draftA.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      const direct = await b.client.rpc('activate_content_strategy', { p_strategy_id: draftA.id });
      expect(direct.error?.code).toBe('P0002');
      // The owner of A, also member of B, cannot activate A's draft "from" B either.
      await expect(activateStrategy(a.client, orgB.id, draftA.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      expect((await getLatestDraft(a.client, orgA.id))?.id).toBe(draftA.id);
    });

    it('anon has no access', async () => {
      const anon = anonClient();
      const read = await anon.from('content_strategies').select('id');
      expect(read.data ?? []).toEqual([]);
      const rpc = await anon.rpc('activate_content_strategy', { p_strategy_id: draftB });
      expect(rpc.error).not.toBeNull();
    });
  });
});
