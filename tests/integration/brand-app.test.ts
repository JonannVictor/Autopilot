// Brand Brain end-to-end over HTTP against the running app (TEST_APP_URL).
// Forms are posted like a browser without JavaScript, so the real Server
// Actions of /brand run unchanged, including crafted requests a UI would
// never send (member posting, tampered organization_id, reused action ids).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getBrandProfile, listServices, toBrandProfile } from '@/lib/brand/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import {
  appConfigured,
  appFetch,
  CookieJar,
  deleteOwnedOrganizations,
  env,
  postForm,
  readFormFields,
  signIn,
  submitForm,
  type FormFields,
} from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const BRAND_FORM = 'brand-brain-form';

const brandFields: FormFields = {
  name: 'Org A Brand App',
  segment: 'Tecnologia',
  city: 'Recife',
  description: 'Criamos sites e sistemas.',
  tone_of_voice: 'Consultivo e acolhedor',
  audience: 'Donos de pequenos negócios',
  persona_name: 'Carlos',
  persona_description: 'Dono de restaurante',
  persona_pains: ['Pouco movimento'],
  persona_desires: ['Casa cheia'],
  objectives: ['Geração de leads', 'Relacionamento'],
  differentials: ['Suporte humano'],
  forbidden_words: ['milagre'],
  brand_context: 'Empresa familiar.',
  color_hex: ['#123ABC'],
  color_name: ['primária'],
  logo_url: 'https://cdn.example.com/org-a-app.png',
};

describe.skipIf(!appConfigured)('App: Brand Brain over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  const jarA = new CookieJar();

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Brand App', segment: 'S', city: 'C', description: 'D' });
    orgB = await createOrganization(b.client, { name: 'Org B Brand App', segment: 'S', city: 'C', description: 'D' });
    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    jarA.set('autopilot_org', orgA.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('owner', () => {
    it('opens /brand with the real organization data', async () => {
      const response = await appFetch('/brand', { jar: jarA });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('Org A Brand App');
      expect(html).toContain('Brand Brain preenchido');
      expect(html).toContain('Salvar Brand Brain');
      expect(html).not.toContain('Org B Brand App');
    });

    it('validates on the server and saves nothing when invalid', async () => {
      const response = await submitForm(
        '/brand',
        jarA,
        { ...brandFields, logo_url: 'http://inseguro.com/logo.png', color_hex: ['azul'] },
        BRAND_FORM,
      );
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('Informe uma URL válida começando com https://.');
      expect(html).toContain('Cor inválida: use o formato #RRGGBB.');
      expect((await getBrandProfile(a.client, orgA.id))?.tone_of_voice).toBeNull();
    });

    it('saves, and the data is there after reloading', async () => {
      const response = await submitForm(
        '/brand',
        jarA,
        { ...brandFields, name: 'Org A Brand App Renomeada' },
        BRAND_FORM,
      );
      expect(response.status).toBe(200);
      const saved = await response.text();
      expect(saved).toContain('Brand Brain salvo.');
      // The re-rendered page (and the sidebar) already shows the new name.
      expect(saved).toContain('Org A Brand App Renomeada');

      const html = await (await appFetch('/brand', { jar: jarA })).text();
      for (const text of ['Consultivo e acolhedor', 'Relacionamento', 'Suporte humano', '#123ABC', 'Carlos']) {
        expect(html).toContain(text);
      }

      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id))).toEqual({
        toneOfVoice: 'Consultivo e acolhedor',
        audience: 'Donos de pequenos negócios',
        persona: { name: 'Carlos', description: 'Dono de restaurante', pains: ['Pouco movimento'], desires: ['Casa cheia'] },
        objectives: ['Geração de leads', 'Relacionamento'],
        differentials: ['Suporte humano'],
        forbiddenWords: ['milagre'],
        context: 'Empresa familiar.',
        colors: [{ hex: '#123ABC', name: 'primária' }],
        logoUrl: 'https://cdn.example.com/org-a-app.png',
      });
    });

    it('ignores an organization_id sent in the form', async () => {
      await submitForm('/brand', jarA, { ...brandFields, organization_id: orgB.id, tone_of_voice: 'Com id adulterado' }, BRAND_FORM);
      expect((await getBrandProfile(a.client, orgA.id))?.tone_of_voice).toBe('Com id adulterado');
      expect((await getBrandProfile(b.client, orgB.id))?.tone_of_voice).toBeNull();
    });

    it('creates, edits, deactivates and deletes a service', async () => {
      const created = await submitForm(
        '/brand',
        jarA,
        { name: 'Landing page', price: '1.200,00', description: 'Página de vendas', active: 'on' },
        'service-create-form',
      );
      expect(await created.text()).toContain('Serviço criado.');
      const [service] = await listServices(a.client, orgA.id);
      expect(service).toMatchObject({ name: 'Landing page', price: 1200, description: 'Página de vendas', active: true });
      expect(await (await appFetch('/brand', { jar: jarA })).text()).toContain('Landing page');

      const invalid = await submitForm('/brand', jarA, { name: '', price: 'abc' }, `service-edit-${service.id}`);
      const invalidHtml = await invalid.text();
      expect(invalidHtml).toContain('Informe o nome do serviço.');
      expect(invalidHtml).toContain('Preço inválido');

      await submitForm(
        '/brand',
        jarA,
        { name: 'Landing page PRO', price: '', description: '', active: 'on' },
        `service-edit-${service.id}`,
      );
      expect((await listServices(a.client, orgA.id))[0]).toMatchObject({
        name: 'Landing page PRO',
        price: null,
        description: null,
      });

      await submitForm('/brand', jarA, {}, `service-toggle-${service.id}`);
      expect((await listServices(a.client, orgA.id))[0].active).toBe(false);

      // The Brand Context (preview on the page) only lists active services.
      const withInactive = await (await appFetch('/brand', { jar: jarA })).text();
      const contextJson = withInactive.slice(withInactive.indexOf('Contexto estruturado para a IA'));
      expect(contextJson).toContain('&quot;services&quot;: []');

      await submitForm('/brand', jarA, {}, `service-delete-${service.id}`);
      expect(await listServices(a.client, orgA.id)).toEqual([]);
    });
  });

  describe('member and other organizations', () => {
    let serviceB: string;
    let createFields: [string, string][];
    let toggleFields: [string, string][];

    beforeAll(async () => {
      const { data, error } = await b.client
        .from('services')
        .insert({ organization_id: orgB.id, name: 'Serviço B' })
        .select('id')
        .single();
      if (error) throw error;
      serviceB = data.id;

      // Action fields captured from A's own organization, to replay them as a member of B.
      createFields = await readFormFields('/brand', jarA, 'service-create-form');
      const { data: own } = await a.client
        .from('services')
        .insert({ organization_id: orgA.id, name: 'Serviço A' })
        .select('id')
        .single();
      toggleFields = (await readFormFields('/brand', jarA, `service-toggle-${own!.id}`)).filter(([name]) => name !== 'id');

      const membership = await b.client
        .from('organization_members')
        .insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
      if (membership.error) throw membership.error;
    });

    it('a member sees the Brand Brain read-only', async () => {
      const jar = jarA.clone();
      jar.set('autopilot_org', orgB.id);
      const html = await (await appFetch('/brand', { jar })).text();
      expect(html).toContain('Org B Brand App');
      expect(html).toContain('somente proprietários e administradores podem alterá-lo');
      expect(html).toContain('Serviço B');
      expect(html).not.toContain('Salvar Brand Brain');
      expect(html).not.toContain('service-create-form');
    });

    it('a member posting the Brand Brain form is refused by the server', async () => {
      const jar = jarA.clone();
      jar.set('autopilot_org', orgB.id);
      const response = await submitForm('/brand', jar, { ...brandFields, name: 'Org B hack' }, BRAND_FORM);
      expect(await response.text()).toContain('Somente proprietários e administradores podem alterar o Brand Brain.');

      const { data } = await b.client.from('organizations').select('name').eq('id', orgB.id).single();
      expect(data?.name).toBe('Org B Brand App');
      expect((await getBrandProfile(b.client, orgB.id))?.tone_of_voice).toBeNull();
    });

    it('a member replaying service actions is refused by the server', async () => {
      const jar = jarA.clone();
      jar.set('autopilot_org', orgB.id);

      const create = await postForm('/brand', jar, createFields, { name: 'Do membro', price: '', active: 'on' });
      expect(await create.text()).toContain('Somente proprietários e administradores podem alterar o Brand Brain.');

      const toggle = await postForm('/brand', jar, toggleFields, { id: serviceB, active: 'false' });
      expect(await toggle.text()).toContain('Somente proprietários e administradores podem alterar o Brand Brain.');

      expect(await listServices(b.client, orgB.id)).toMatchObject([{ id: serviceB, name: 'Serviço B', active: true }]);
    });

    it("the owner of A cannot act on B's service through A's organization", async () => {
      // Current organization A (owner), but the id belongs to B: scoped to A, nothing matches.
      const response = await postForm('/brand', jarA, toggleFields, { id: serviceB, active: 'false' });
      expect(await response.text()).toContain('o registro não existe ou você não tem permissão');
      expect((await listServices(b.client, orgB.id))[0].active).toBe(true);
    });

    it("the user of B never sees A's Brand Brain", async () => {
      const jarB = new CookieJar();
      await submitForm('/login', jarB, { email: env.b.email, password: env.b.password });
      jarB.set('autopilot_org', orgA.id); // not a member of A: ignored
      const html = await (await appFetch('/brand', { jar: jarB })).text();
      expect(html).toContain('Org B Brand App');
      expect(html).not.toContain('Org A Brand App');
      expect(html).not.toContain('Consultivo e acolhedor');
      expect(html).not.toContain('Com id adulterado');
    });
  });
});
