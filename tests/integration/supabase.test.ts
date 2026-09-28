// Organization + security rules against the real Supabase project, through the
// same repository functions the app uses, authenticated as real test users.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertAccountCanBeDeleted, getSoleOwnedOrganizations, SoleOwnerError } from '@/lib/account/deletion';
import {
  createOrganization,
  OrganizationLimitError,
  resolveCurrentOrganization,
  type Organization,
} from '@/lib/organization/repository';
import { anonClient, deleteOwnedOrganizations, env, signIn, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

describe.skipIf(!supabaseConfigured)('Supabase: auth, organizations and tenant isolation', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('anon (no session)', () => {
    it('cannot read tenant tables', async () => {
      const { data, error } = await anonClient().from('organizations').select('id');
      expect(data).toBeNull();
      expect(error?.code).toBe('42501');
    });

    it('cannot call create_organization', async () => {
      const { error } = await anonClient().rpc('create_organization', { p_name: 'X', p_slug: 'x-anon' });
      expect(error?.code).toBe('42501');
    });
  });

  describe('first access', () => {
    it('has a profile created from auth.users (no duplicated data)', async () => {
      const { data, error } = await a.client.from('profiles').select('id, name').eq('id', a.user.id).single();
      expect(error).toBeNull();
      expect(data).toEqual({ id: a.user.id, name: 'Teste A' });
    });

    it('a user without organization resolves to null', async () => {
      expect(await resolveCurrentOrganization(a.client, a.user.id)).toBeNull();
    });

    it('creating the first organization makes the caller its owner', async () => {
      orgA = await createOrganization(a.client, {
        name: 'Org A Integração',
        segment: 'Agência digital',
        city: 'Recife',
        description: 'Organização de teste.',
      });
      expect(orgA.slug).toBe('org-a-integracao');
      expect(orgA.city).toBe('Recife');
      expect(orgA.created_by).toBe(a.user.id);

      const current = await resolveCurrentOrganization(a.client, a.user.id);
      expect(current?.organization.id).toBe(orgA.id);
      expect(current?.role).toBe('owner');
      expect(current?.memberships).toHaveLength(1);
    });

    it('also creates the default brand profile and settings', async () => {
      const brand = await a.client.from('brand_profiles').select('id').eq('organization_id', orgA.id);
      const settings = await a.client.from('organization_settings').select('autonomy_level').eq('organization_id', orgA.id);
      expect(brand.data).toHaveLength(1);
      expect(settings.data).toEqual([{ autonomy_level: 'assisted' }]);
    });

    it('a second organization is refused with OrganizationLimitError', async () => {
      await expect(createOrganization(a.client, { name: 'Segunda Org A' })).rejects.toBeInstanceOf(
        OrganizationLimitError,
      );
      const { data } = await a.client.from('organization_members').select('id').eq('user_id', a.user.id);
      expect(data).toHaveLength(1);
    });
  });

  describe('isolation between organizations', () => {
    beforeAll(async () => {
      orgB = await createOrganization(b.client, { name: 'Org B Integração', city: 'Olinda' });
    });

    it('A cannot read B', async () => {
      const { data, error } = await a.client.from('organizations').select('id').eq('id', orgB.id);
      expect(error).toBeNull();
      expect(data).toEqual([]);
      const members = await a.client.from('organization_members').select('id').eq('organization_id', orgB.id);
      expect(members.data).toEqual([]);
    });

    it('A cannot update or delete B', async () => {
      const updated = await a.client.from('organizations').update({ name: 'hack' }).eq('id', orgB.id).select('id');
      expect(updated.data).toEqual([]);
      const deleted = await a.client.from('organizations').delete().eq('id', orgB.id).select('id');
      expect(deleted.data).toEqual([]);
      const { data } = await b.client.from('organizations').select('name').eq('id', orgB.id).single();
      expect(data?.name).toBe('Org B Integração');
    });

    it('sending B organization_id in a write does not bypass RLS', async () => {
      const { error } = await a.client
        .from('content_items')
        .insert({ organization_id: orgB.id, type: 'post', title: 'invasão' });
      expect(error?.code).toBe('42501');

      const membership = await a.client
        .from('organization_members')
        .insert({ organization_id: orgB.id, user_id: a.user.id, role: 'owner' });
      expect(membership.error?.code).toBe('42501');
    });

    it('asking for B as the current organization falls back to A own organization', async () => {
      const current = await resolveCurrentOrganization(a.client, a.user.id, orgB.id);
      expect(current?.organization.id).toBe(orgA.id);
      expect(current?.role).toBe('owner');
      expect(current?.memberships.map((m) => m.organization.id)).toEqual([orgA.id]);
    });
  });

  describe('multiple organizations', () => {
    beforeAll(async () => {
      const { error } = await b.client
        .from('organization_members')
        .insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
      if (error) throw error;
    });

    it('resolves the preferred organization with the right role', async () => {
      const current = await resolveCurrentOrganization(a.client, a.user.id, orgB.id);
      expect(current?.organization.id).toBe(orgB.id);
      expect(current?.role).toBe('member');
      expect(current?.memberships.map((m) => [m.organization.id, m.role])).toEqual([
        [orgA.id, 'owner'],
        [orgB.id, 'member'],
      ]);
    });

    it('defaults to the oldest membership without a preference', async () => {
      const current = await resolveCurrentOrganization(a.client, a.user.id);
      expect(current?.organization.id).toBe(orgA.id);
    });

    it('a member of B still cannot change B', async () => {
      const updated = await a.client.from('organizations').update({ name: 'hack' }).eq('id', orgB.id).select('id');
      expect(updated.data).toEqual([]);
    });
  });

  describe('sole owner rule (account deletion)', () => {
    it('lists only organizations where the user is the only owner', async () => {
      expect(await getSoleOwnedOrganizations(a.client, a.user.id)).toEqual([{ id: orgA.id, name: orgA.name }]);
      expect(await getSoleOwnedOrganizations(b.client, b.user.id)).toEqual([{ id: orgB.id, name: orgB.name }]);
    });

    it('blocks deleting a sole owner', async () => {
      await expect(assertAccountCanBeDeleted(a.client, a.user.id)).rejects.toBeInstanceOf(SoleOwnerError);
    });

    it('allows it once another owner exists', async () => {
      const { error } = await b.client
        .from('organization_members')
        .update({ role: 'owner' })
        .eq('organization_id', orgB.id)
        .eq('user_id', a.user.id);
      expect(error).toBeNull();
      await expect(assertAccountCanBeDeleted(b.client, b.user.id)).resolves.toBeUndefined();
    });
  });

  describe('session', () => {
    it('a signed-out session is rejected by the Auth server even if the token was copied', async () => {
      const { client, session } = await signIn(env.a);
      const copiedToken = session.access_token;

      await expect(anonClient().auth.getUser(copiedToken)).resolves.toMatchObject({ error: null });
      const { error } = await client.auth.signOut({ scope: 'local' });
      expect(error).toBeNull();

      const afterLogout = await anonClient().auth.getUser(copiedToken);
      expect(afterLogout.data.user).toBeNull();
      expect(afterLogout.error).not.toBeNull();

      // Local JWT verification alone would still accept it: that is why the app
      // authorizes with getUser() and not getClaims().
      const claims = await anonClient().auth.getClaims(copiedToken);
      expect(claims.data?.claims.sub).toBe(a.user.id);
    });
  });
});
