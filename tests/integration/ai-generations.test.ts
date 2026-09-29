// ai_generations (migration 0011) against the real Supabase project:
// grants and RLS as the API roles see them. Users can never write cost
// records; owners/admins read only their own organization's rows.
//
// Reading tests need rows, and only the backend (service_role) can create
// them: they run when SUPABASE_SECRET_KEY is available to the test process
// (.env.local / .env.test.local) and are skipped otherwise.

import { createClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toGenerationRow, type AiGenerationRecord } from '@/lib/ai/generations';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import type { Database } from '@/types/database';
import { anonClient, deleteOwnedOrganizations, env, signIn, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';

function record(organizationId: string, userId: string, model: string): AiGenerationRecord {
  return {
    feature: 'brand_extraction',
    task: 'brand_analysis',
    organizationId,
    userId,
    provider: 'anthropic',
    model,
    requestedModel: model,
    usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costUsd: 0.01,
    durationMs: 1000,
    status: 'success',
    errorCode: null,
  };
}

describe.skipIf(!supabaseConfigured)('ai_generations: grants and RLS', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Gerações' });
    orgB = await createOrganization(b.client, { name: 'Org B Gerações' });
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  it('anon has no access at all', async () => {
    const { error } = await anonClient().from('ai_generations').select('id').limit(1);
    expect(error?.code).toBe('42501');
  });

  it('a signed-in owner cannot create, change or delete cost records', async () => {
    const insert = await a.client.from('ai_generations').insert(toGenerationRow(record(orgA.id, a.user.id, 'forjado')));
    expect(insert.error?.code).toBe('42501');

    const update = await a.client.from('ai_generations').update({ estimated_cost: 0 }).eq('organization_id', orgA.id);
    expect(update.error?.code).toBe('42501');

    const remove = await a.client.from('ai_generations').delete().eq('organization_id', orgA.id);
    expect(remove.error?.code).toBe('42501');
  });

  describe.skipIf(!secretKey)('with rows written by the backend (service_role)', () => {
    let service: ReturnType<typeof createClient<Database>>;

    beforeAll(async () => {
      service = createClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
      const { error } = await service
        .from('ai_generations')
        .insert([
          toGenerationRow(record(orgA.id, a.user.id, 'modelo-org-a')),
          toGenerationRow(record(orgB.id, b.user.id, 'modelo-org-b')),
        ]);
      if (error) throw error;
    });

    it('each owner reads only their own organization', async () => {
      const own = await a.client.from('ai_generations').select('organization_id, model, input_tokens, estimated_cost');
      expect(own.error).toBeNull();
      expect(own.data).toEqual([{ organization_id: orgA.id, model: 'modelo-org-a', input_tokens: 1000, estimated_cost: 0.01 }]);

      const other = await a.client.from('ai_generations').select('id').eq('organization_id', orgB.id);
      expect(other.data).toEqual([]);

      const ofB = await b.client.from('ai_generations').select('model');
      expect(ofB.data).toEqual([{ model: 'modelo-org-b' }]);
    });

    it('a member cannot read the cost records; an admin can', async () => {
      const membership = await a.client
        .from('organization_members')
        .insert({ organization_id: orgA.id, user_id: b.user.id, role: 'member' })
        .select('id')
        .single();
      if (membership.error) throw membership.error;

      const asMember = await b.client.from('ai_generations').select('model').eq('organization_id', orgA.id);
      expect(asMember.data).toEqual([]);

      const promoted = await a.client.from('organization_members').update({ role: 'admin' }).eq('id', membership.data.id);
      if (promoted.error) throw promoted.error;
      const asAdmin = await b.client.from('ai_generations').select('model').eq('organization_id', orgA.id);
      expect(asAdmin.data).toEqual([{ model: 'modelo-org-a' }]);

      // Still read-only as admin.
      const tamper = await b.client.from('ai_generations').update({ estimated_cost: 0 }).eq('organization_id', orgA.id);
      expect(tamper.error?.code).toBe('42501');
    });

    it('rows go away with their organization (cascade)', async () => {
      await deleteOwnedOrganizations(a.client, a.user.id);
      const { data } = await service.from('ai_generations').select('id').eq('organization_id', orgA.id);
      expect(data).toEqual([]);
    });
  });
});
