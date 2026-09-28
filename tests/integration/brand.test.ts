// Brand Brain against the real Supabase project: permissions per role, tenant
// isolation, database limits and the Brand Context, through the same
// repository functions the app uses, authenticated as real test users.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadBrandContext } from '@/lib/brand/context';
import {
  createService,
  deleteService,
  getBrandProfile,
  listServices,
  RecordNotWritableError,
  setServiceActive,
  toBrandProfile,
  updateBrandProfile,
  updateService,
} from '@/lib/brand/repository';
import type { BrandProfileInput, Service } from '@/lib/brand/types';
import {
  createOrganization,
  OrganizationNotWritableError,
  updateOrganizationDetails,
  type Organization,
} from '@/lib/organization/repository';
import { deleteOwnedOrganizations, env, signIn, supabaseConfigured } from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const profileA: BrandProfileInput = {
  toneOfVoice: 'Próximo e direto',
  audience: 'Pequenas empresas do Nordeste',
  persona: { name: 'Ana', description: 'Dona de clínica', pains: ['Sem tempo'], desires: ['Mais pacientes'] },
  differentials: ['Atendimento em 24h'],
  forbiddenWords: ['barato'],
  context: 'Contexto da Org A.',
  objectives: ['Geração de leads', 'Autoridade'],
  colors: [{ hex: '#8B5CF6', name: 'primária' }],
  logoUrl: 'https://cdn.example.com/org-a.png',
};

const profileB: BrandProfileInput = {
  ...profileA,
  toneOfVoice: 'Tom secreto da Org B',
  context: 'Contexto secreto da Org B.',
  objectives: ['Vendas'],
};

describe.skipIf(!supabaseConfigured)('Supabase: Brand Brain', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, {
      name: 'Org A Brand',
      segment: 'Agência digital',
      city: 'Recife',
      description: 'Org A de teste.',
    });
    orgB = await createOrganization(b.client, {
      name: 'Org B Brand',
      segment: 'Clínica',
      city: 'Olinda',
      description: 'Org B de teste.',
    });
    await updateBrandProfile(b.client, orgB.id, profileB);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('brand profile: owner', () => {
    it('starts empty (created by create_organization)', async () => {
      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id))).toMatchObject({
        toneOfVoice: null,
        objectives: [],
        colors: [],
      });
    });

    it('the owner edits the brand profile and it persists', async () => {
      await updateBrandProfile(a.client, orgA.id, profileA);
      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id))).toEqual(profileA);
    });

    it('the owner edits the organization details (slug is kept)', async () => {
      const updated = await updateOrganizationDetails(a.client, orgA.id, {
        name: 'Org A Brand Editada',
        segment: 'Tecnologia',
        city: 'Recife',
        description: 'Descrição editada.',
      });
      expect(updated).toMatchObject({ name: 'Org A Brand Editada', segment: 'Tecnologia', slug: orgA.slug });
    });
  });

  describe('brand profile: another organization', () => {
    it('cannot read it', async () => {
      expect(await getBrandProfile(b.client, orgA.id)).toBeNull();
    });

    it('cannot change it, even sending the organization_id directly', async () => {
      await expect(updateBrandProfile(b.client, orgA.id, profileB)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(
        updateOrganizationDetails(b.client, orgA.id, { name: 'hack', segment: null, city: null, description: null }),
      ).rejects.toBeInstanceOf(OrganizationNotWritableError);

      const direct = await b.client
        .from('brand_profiles')
        .update({ tone_of_voice: 'hack' })
        .eq('organization_id', orgA.id)
        .select('id');
      expect(direct.data).toEqual([]);

      const insert = await b.client.from('brand_profiles').insert({ organization_id: orgA.id });
      expect(insert.error).not.toBeNull();

      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id))).toEqual(profileA);
    });
  });

  describe('services', () => {
    let service: Service;

    it('the owner creates a service', async () => {
      service = await createService(a.client, orgA.id, {
        name: 'Site institucional',
        description: 'Site completo',
        price: 2500,
        active: true,
      });
      expect(service).toMatchObject({ name: 'Site institucional', price: 2500, active: true });
      expect(await listServices(a.client, orgA.id)).toEqual([service]);
    });

    it('the owner edits it', async () => {
      const edited = await updateService(a.client, orgA.id, service.id, {
        name: 'Site institucional premium',
        description: null,
        price: 3999.9,
        active: true,
      });
      expect(edited).toMatchObject({ name: 'Site institucional premium', description: null, price: 3999.9 });
    });

    it('the owner deactivates and reactivates it', async () => {
      expect((await setServiceActive(a.client, orgA.id, service.id, false)).active).toBe(false);
      expect(await listServices(a.client, orgA.id, { activeOnly: true })).toEqual([]);
      expect((await setServiceActive(a.client, orgA.id, service.id, true)).active).toBe(true);
    });

    it('another organization cannot see, change or delete it', async () => {
      expect(await listServices(b.client, orgA.id)).toEqual([]);
      await expect(
        updateService(b.client, orgA.id, service.id, { name: 'hack', description: null, price: null, active: true }),
      ).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(setServiceActive(b.client, orgA.id, service.id, false)).rejects.toBeInstanceOf(
        RecordNotWritableError,
      );
      await expect(deleteService(b.client, orgA.id, service.id)).rejects.toBeInstanceOf(RecordNotWritableError);
      // Scoping the id to its own organization does not help either.
      await expect(setServiceActive(b.client, orgB.id, service.id, false)).rejects.toBeInstanceOf(
        RecordNotWritableError,
      );

      const insert = await b.client.from('services').insert({ organization_id: orgA.id, name: 'invasão' });
      expect(insert.error?.code).toBe('42501');

      expect(await listServices(a.client, orgA.id)).toMatchObject([{ id: service.id, name: 'Site institucional premium' }]);
    });

    it('the owner deletes it', async () => {
      await deleteService(a.client, orgA.id, service.id);
      expect(await listServices(a.client, orgA.id)).toEqual([]);
      await expect(deleteService(a.client, orgA.id, service.id)).rejects.toBeInstanceOf(RecordNotWritableError);
    });
  });

  describe('database limits (direct Data API writes bypassing the app)', () => {
    it.each([
      ['oversized tone of voice', { tone_of_voice: 'a'.repeat(501) }],
      ['oversized brand context', { brand_context: 'a'.repeat(4001) }],
      ['non-https logo', { logo_url: 'javascript:alert(1)' }],
      ['too many objectives', { objectives: Array.from({ length: 11 }, (_, i) => `o${i}`) }],
      ['oversized differentials', { differentials: Array(12).fill('a'.repeat(201)) }],
      ['too many forbidden words', { forbidden_words: Array.from({ length: 51 }, (_, i) => `w${i}`) }],
      ['huge persona', { persona: { description: 'a'.repeat(9000) } }],
      ['too many colors', { colors: Array(11).fill({ hex: '#000000', name: '' }) }],
      ['persona that is not an object', { persona: ['x'] }],
    ])('rejects %s', async (_label, values) => {
      const { error } = await a.client.from('brand_profiles').update(values).eq('organization_id', orgA.id);
      expect(error?.code).toBe('23514');
    });

    it.each([
      ['empty name', { name: '  ' }],
      ['oversized name', { name: 'a'.repeat(161) }],
      ['oversized description', { name: 'x', description: 'a'.repeat(1001) }],
      ['negative price', { name: 'x', price: -1 }],
    ])('rejects a service with %s', async (_label, values) => {
      const { error } = await a.client.from('services').insert({ organization_id: orgA.id, ...values });
      expect(error?.code).toBe('23514');
    });

    it('rejects oversized organization details', async () => {
      const { error } = await a.client.from('organizations').update({ description: 'a'.repeat(1001) }).eq('id', orgA.id);
      expect(error?.code).toBe('23514');
    });
  });

  describe('brand context', () => {
    beforeAll(async () => {
      await createService(a.client, orgA.id, { name: 'Tráfego pago', description: null, price: null, active: true });
      await createService(a.client, orgA.id, { name: 'Serviço inativo A', description: null, price: 10, active: false });
      await createService(b.client, orgB.id, { name: 'Serviço secreto B', description: null, price: 1, active: true });
    });

    it('returns only the requested organization, with its active services', async () => {
      const context = await loadBrandContext(a.client, orgA.id);
      expect(context).not.toBeNull();
      expect(context!.organization).toEqual({
        id: orgA.id,
        name: 'Org A Brand Editada',
        segment: 'Tecnologia',
        city: 'Recife',
        description: 'Descrição editada.',
      });
      expect(context!.brand).toEqual({
        toneOfVoice: profileA.toneOfVoice,
        audience: profileA.audience,
        persona: profileA.persona,
        objectives: profileA.objectives,
        differentials: profileA.differentials,
        forbiddenWords: profileA.forbiddenWords,
        context: profileA.context,
        visualIdentity: { colors: profileA.colors, logoUrl: profileA.logoUrl },
      });
      expect(context!.services.map((service) => service.name)).toEqual(['Tráfego pago']);
      expect(context!.settings).toEqual({
        autonomyLevel: 'assisted',
        postingFrequency: { posts: 3, stories: 4, reels: 1 },
      });
      expect(context!.completeness).toEqual({ score: 100, missing: [] });

      const serialized = JSON.stringify(context);
      expect(serialized).not.toContain(orgB.id);
      expect(serialized).not.toContain('Org B');
      expect(serialized).not.toContain('secret');
      expect(serialized).not.toContain('Serviço inativo A');
    });

    it('never returns another organization', async () => {
      expect(await loadBrandContext(a.client, orgB.id)).toBeNull();
      expect(await loadBrandContext(b.client, orgA.id)).toBeNull();
    });
  });

  // Last: A joins B's organization, which changes what A can see.
  describe('roles inside the same organization', () => {
    beforeAll(async () => {
      const { error } = await b.client
        .from('organization_members')
        .insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
      if (error) throw error;
    });

    it('a member reads the Brand Brain and services', async () => {
      expect(toBrandProfile(await getBrandProfile(a.client, orgB.id))).toEqual(profileB);
      expect((await listServices(a.client, orgB.id)).map((service) => service.name)).toEqual(['Serviço secreto B']);
      expect((await loadBrandContext(a.client, orgB.id))?.organization.id).toBe(orgB.id);
    });

    it('a member cannot edit the brand profile, the organization or services', async () => {
      await expect(updateBrandProfile(a.client, orgB.id, profileA)).rejects.toBeInstanceOf(RecordNotWritableError);
      await expect(
        updateOrganizationDetails(a.client, orgB.id, { name: 'hack', segment: null, city: null, description: null }),
      ).rejects.toBeInstanceOf(OrganizationNotWritableError);

      const insert = await a.client.from('services').insert({ organization_id: orgB.id, name: 'do membro' });
      expect(insert.error?.code).toBe('42501');
      const [serviceB] = await listServices(a.client, orgB.id);
      await expect(setServiceActive(a.client, orgB.id, serviceB.id, false)).rejects.toBeInstanceOf(
        RecordNotWritableError,
      );
      await expect(deleteService(a.client, orgB.id, serviceB.id)).rejects.toBeInstanceOf(RecordNotWritableError);

      expect(toBrandProfile(await getBrandProfile(b.client, orgB.id))).toEqual(profileB);
    });

    it('an admin can edit the brand profile and services', async () => {
      const { error } = await b.client
        .from('organization_members')
        .update({ role: 'admin' })
        .eq('organization_id', orgB.id)
        .eq('user_id', a.user.id);
      if (error) throw error;

      const edited = { ...profileB, toneOfVoice: 'Editado pelo admin' };
      await updateBrandProfile(a.client, orgB.id, edited);
      expect(toBrandProfile(await getBrandProfile(b.client, orgB.id))).toEqual(edited);

      const service = await createService(a.client, orgB.id, {
        name: 'Criado pelo admin',
        description: null,
        price: null,
        active: true,
      });
      await deleteService(a.client, orgB.id, service.id);
    });
  });
});
