// Settings and Content Engine end-to-end over HTTP against the running app
// (TEST_APP_URL), which must be serving the current build
// (`npm run build && npx next start -p 3100`).
//
// - /settings: current values, save, server-side validation, member refused.
// - POST /api/content/generate and /api/content/regenerate: origin, session,
//   role, Brand Brain, active strategy, cycle, body and tenant guards run for
//   real. A real generation + regeneration (real model, costs a few cents) only
//   runs with TEST_CONTENT_GENERATION=1 and an AI key in the app.
// - /content Server Actions (edit, delete) are posted like a browser without
//   JavaScript, including crafted requests a UI would never send. The list
//   mounts each editor on demand; the server renders it for the piece opened
//   with /content?item=<id> (the no-JavaScript path), where the forms are read.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_BRAND_PROFILE, updateBrandProfile } from '@/lib/brand/repository';
import { getContentItem, insertContentDrafts, listContentItems } from '@/lib/content/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { getOrganizationSettings } from '@/lib/settings/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import { activeStrategyInput, batch, writtenDraft } from './content-fixtures';
import {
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
  type FormFields,
} from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

const REAL_GENERATION = process.env.TEST_CONTENT_GENERATION === '1';
const SETTINGS_FORM = 'settings-form';

async function post(path: string, jar: CookieJar | undefined, body: object = {}, origin = env.appUrl) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin };
  if (jar) headers.cookie = jar.header();
  return fetch(`${env.appUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' });
}

async function events(response: Response) {
  return (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { type: string; stage?: string; message?: string; created?: number; planned?: number; warnings?: string[] });
}

/** /content with one piece opened: its editor and dialogs are rendered by the server. */
const opened = (contentId: string) => `/content?item=${contentId}`;

function editFields(contentId: string, overrides: FormFields = {}): FormFields {
  return {
    content_id: contentId,
    title: 'Título revisado pela equipe',
    topic: 'Tema revisado',
    concept: 'Ideia revisada.',
    objective: 'relationship',
    pillar: 'Bastidores',
    service_id: '',
    planned_date: '2026-10-10',
    caption: 'Legenda revisada.\n\nCom dois parágrafos.',
    script: '',
    cta: 'Conte nos comentários',
    visual_brief: '',
    ...overrides,
  };
}

describe.skipIf(!appConfigured)('App: Settings and Content Engine over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  let strategyB: string;
  const jarA = new CookieJar();
  /** A's session working in B's organization (as a member). */
  let jarAinB: CookieJar;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Content App', segment: 'Estética', city: 'Recife', description: 'Clínica de estética facial.' });
    orgB = await createOrganization(b.client, { name: 'Org B Content App', segment: 'S', city: 'C', description: 'D' });
    const membership = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (membership.error) throw membership.error;
    strategyB = (await activateStrategy(b.client, orgB.id, (await createStrategyDraft(b.client, orgB.id, activeStrategyInput('Estratégia B'))).id)).id;

    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    jarA.set('autopilot_org', orgA.id);
    jarAinB = jarA.clone();
    jarAinB.set('autopilot_org', orgB.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  // ---------------------------------------------------------------------------
  // /settings
  // ---------------------------------------------------------------------------

  describe('/settings', () => {
    it('shows the current values to the owner', async () => {
      const html = await (await appFetch('/settings', { jar: jarA })).text();
      expect(html).toContain(SETTINGS_FORM);
      expect(html).toMatch(/name="posts"[^>]*value="3"|value="3"[^>]*name="posts"/);
      expect(html).toMatch(/name="stories"[^>]*value="4"|value="4"[^>]*name="stories"/);
    });

    it('validates on the server and saves nothing when invalid', async () => {
      const response = await submitForm('/settings', jarA, { posts: '9', stories: '2', reels: '1' }, SETTINGS_FORM);
      expect(await response.text()).toContain('Posts no feed: informe um número inteiro de 0 a 7.');
      const zero = await submitForm('/settings', jarA, { posts: '0', stories: '0', reels: '0' }, SETTINGS_FORM);
      expect(await zero.text()).toContain('Planeje pelo menos 1 conteúdo por semana.');
      expect((await getOrganizationSettings(a.client, orgA.id)).postingFrequency).toEqual({ posts: 3, stories: 4, reels: 1 });
    });

    it('saves the frequency and shows it on reload', async () => {
      const response = await submitForm('/settings', jarA, { posts: '2', stories: '2', reels: '1' }, SETTINGS_FORM);
      expect(await response.text()).toContain('Configurações salvas.');
      expect((await getOrganizationSettings(a.client, orgA.id)).postingFrequency).toEqual({ posts: 2, stories: 2, reels: 1 });
      const html = await (await appFetch('/settings', { jar: jarA })).text();
      expect(html).toMatch(/name="posts"[^>]*value="2"|value="2"[^>]*name="posts"/);
    });

    it('a member sees the settings read-only and is refused by the server', async () => {
      const html = await (await appFetch('/settings', { jar: jarAinB })).text();
      expect(html).toContain('somente proprietários e administradores podem alterá-las');
      expect(html).not.toContain(SETTINGS_FORM);
      // Action fields captured from A's own page, replayed as a member of B.
      const hidden = await readFormFields('/settings', jarA, SETTINGS_FORM);
      const response = await postForm('/settings', jarAinB, hidden, { posts: '7', stories: '14', reels: '7' });
      expect(await response.text()).toContain('Somente proprietários e administradores podem alterar as configurações.');
      expect((await getOrganizationSettings(b.client, orgB.id)).postingFrequency).toEqual({ posts: 3, stories: 4, reels: 1 });
    });
  });

  // ---------------------------------------------------------------------------
  // Generation guards
  // ---------------------------------------------------------------------------

  describe('POST /api/content/generate guards', () => {
    it('requires a session and refuses cross-site requests', async () => {
      expect(redirectPath(await post('/api/content/generate', undefined))).toMatch(/^\/login/);
      expect((await post('/api/content/generate', jarA, {}, 'https://evil.example.com')).status).toBe(403);
    });

    it('refuses while the Brand Brain does not say for whom the company works (members reach this check too)', async () => {
      const response = await post('/api/content/generate', jarAinB);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'incomplete_brand' });
      expect(await listContentItems(b.client, orgB.id)).toEqual([]);
    });

    it('refuses without an active strategy', async () => {
      await updateBrandProfile(a.client, orgA.id, { ...EMPTY_BRAND_PROFILE, audience: 'Mulheres de 30 a 50 anos em Recife.', forbiddenWords: ['milagre'] });
      const response = await post('/api/content/generate', jarA);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'no_strategy' });
      const html = await (await appFetch('/content', { jar: jarA })).text();
      expect(html).toContain('Ative uma estratégia antes de gerar conteúdos');
    });

    it('refuses when the cycle of the active strategy is fully planned', async () => {
      const input = activeStrategyInput('Estratégia A');
      const strategy = await activateStrategy(a.client, orgA.id, (await createStrategyDraft(a.client, orgA.id, input)).id);
      const [last] = await insertContentDrafts(a.client, orgA.id, strategy.id, batch([writtenDraft({ title: 'Último dia do ciclo', plannedDate: input.periodEnd })]));
      const response = await post('/api/content/generate', jarA);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'cycle_complete' });
      await a.client.from('content_items').delete().eq('id', last.id);
    });

    it.skipIf(!REAL_GENERATION)(
      'generates a real week as drafts that follow the strategy, then regenerates one',
      async () => {
        const response = await post('/api/content/generate', jarA);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('ndjson');
        const stream = await events(response);
        const last = stream.at(-1)!;
        expect(last, last.message).toMatchObject({ type: 'result' });
        expect(stream.filter((event) => event.type === 'stage').map((event) => event.stage)).toEqual(['preparing', 'writing', 'validating', 'saving']);

        const items = await listContentItems(a.client, orgA.id);
        expect(items.length).toBe(last.created);
        expect(last.planned).toBe(5); // 2 posts + 2 stories + 1 reel (settings saved above)
        const strategyPillars = ['Educação', 'Bastidores', 'Conversão'];
        for (const item of items) {
          expect(item.status).toBe('draft');
          expect(strategyPillars).toContain(item.pillar);
          expect(item.title && item.topic && item.concept && item.objective).toBeTruthy();
          if (item.format === 'post') expect(item.caption).toBeTruthy();
          if (item.format === 'story') expect(item.script).toBeTruthy();
          if (item.format === 'reel') expect(item.script && item.caption).toBeTruthy();
        }
        expect(JSON.stringify(items).toLowerCase()).not.toContain('milagre');
        const formats = items.map((item) => item.format);
        expect(formats.filter((format) => format === 'post').length).toBeLessThanOrEqual(2);
        expect(formats.filter((format) => format === 'reel').length).toBeLessThanOrEqual(1);
        console.info(
          '[content-app] generated',
          JSON.stringify(items.map((item) => ({ format: item.format, pillar: item.pillar, title: item.title, objective: item.objective, warnings: item.generation?.warnings }))),
          JSON.stringify({ warnings: last.warnings, model: items[0]?.generation?.model }),
        );

        const target = items[0];
        const regen = await post('/api/content/regenerate', jarA, { contentId: target.id });
        const regenEvents = await events(regen);
        expect(regenEvents.at(-1), regenEvents.at(-1)?.message).toMatchObject({ type: 'result' });
        const rewritten = await getContentItem(a.client, orgA.id, target.id);
        expect(rewritten).toMatchObject({ id: target.id, format: target.format, pillar: target.pillar, plannedDate: target.plannedDate, status: 'draft' });
        expect(rewritten?.title).not.toBe(target.title);
        expect(rewritten?.generation?.regeneratedAt).toBeTruthy();
        console.info('[content-app] regenerated', JSON.stringify({ before: target.title, after: rewritten?.title }));
      },
      300_000,
    );
  });

  // ---------------------------------------------------------------------------
  // /content page, Server Actions and regeneration guards
  // ---------------------------------------------------------------------------

  describe('/content page and Server Actions', () => {
    let strategyA: string;
    let draftA: string;
    let toDelete: string;
    let draftB: string;
    let approvedB: string;

    beforeAll(async () => {
      const current = await a.client.from('content_strategies').select('id').eq('organization_id', orgA.id).eq('status', 'active').single();
      strategyA = current.data!.id;
      const itemsA = await insertContentDrafts(
        a.client,
        orgA.id,
        strategyA,
        batch([writtenDraft({ title: 'Rascunho da Org A para editar' }), writtenDraft({ title: 'Rascunho da Org A para excluir', format: 'story', caption: null, script: 'Tela 1: oi' })]),
      );
      draftA = itemsA[0].id;
      toDelete = itemsA[1].id;
      const itemsB = await insertContentDrafts(b.client, orgB.id, strategyB, batch([writtenDraft({ title: 'Rascunho secreto da Org B' }), writtenDraft({ title: 'Aprovado da Org B' })]));
      draftB = itemsB[0].id;
      approvedB = itemsB[1].id;
      const approve = await b.client.from('content_items').update({ status: 'approved' }).eq('id', approvedB);
      if (approve.error) throw approve.error;
    });

    it('shows the drafts with format, pillar and actions to the organization only', async () => {
      const html = await (await appFetch('/content', { jar: jarA })).text();
      expect(html).toContain('Rascunho da Org A para editar');
      expect(html).toContain(`content-delete-${draftA}`);
      expect(html).toMatch(/Pilar: (<!-- -->)?Educação/);
      expect(html).toMatch(/class="format-badge post"[^>]*>Post</);
      expect(html).toContain('CICLO DA ESTRATÉGIA ATIVA');
      expect(html).not.toContain('Rascunho secreto da Org B');
      // The list carries no editor: it is mounted when opened, or rendered for the piece opened from the URL.
      expect(html).toContain(`href="${opened(draftA)}#content-${draftA}"`);
      expect(html).not.toMatch(/<form[^>]*id="content-edit-/);
      expect(await (await appFetch(opened(draftA), { jar: jarA })).text()).toMatch(new RegExp(`<form[^>]*id="content-edit-${draftA}"`));
      expect(await (await appFetch(opened(draftB), { jar: jarA })).text()).not.toContain(`content-edit-${draftB}`);
    });

    it('validates edits on the server and saves nothing when invalid', async () => {
      const empty = await submitForm(opened(draftA), jarA, editFields(draftA, { title: '', caption: '' }), `content-edit-${draftA}`);
      const text = await empty.text();
      expect(text).toContain('Informe o título ou gancho.');
      expect(text).toContain('Informe a legenda.');
      const pillar = await submitForm(opened(draftA), jarA, editFields(draftA, { pillar: 'Pilar inventado' }), `content-edit-${draftA}`);
      expect(await pillar.text()).toContain('Escolha um pilar da estratégia.');
      expect((await getContentItem(a.client, orgA.id, draftA))?.title).toBe('Rascunho da Org A para editar');
    });

    it('saves an edited draft', async () => {
      const response = await submitForm(opened(draftA), jarA, editFields(draftA), `content-edit-${draftA}`);
      expect(await response.text()).toContain('Rascunho salvo.');
      const saved = await getContentItem(a.client, orgA.id, draftA);
      expect(saved).toMatchObject({
        title: 'Título revisado pela equipe',
        pillar: 'Bastidores',
        objective: 'relationship',
        plannedDate: '2026-10-10',
        caption: 'Legenda revisada.\n\nCom dois parágrafos.',
        script: null,
        status: 'draft',
      });
      expect(saved?.generation?.editedAt).toBeTruthy();
    });

    it('deletes a draft', async () => {
      await submitForm('/content', jarA, {}, `content-delete-${toDelete}`);
      expect(await getContentItem(a.client, orgA.id, toDelete)).toBeNull();
    });

    it("cannot edit nor delete B's draft through A's organization", async () => {
      const hidden = (await readFormFields(opened(draftA), jarA, `content-edit-${draftA}`)).filter(([name]) => name !== 'content_id');
      const edit = await postForm(opened(draftA), jarA, hidden, editFields(draftB, { title: 'Invadido' }));
      expect(await edit.text()).toContain('Este conteúdo não é mais um rascunho desta organização');
      const deleteHidden = (await readFormFields('/content', jarA, `content-delete-${draftA}`)).filter(([name]) => name !== 'content_id');
      await postForm('/content', jarA, deleteHidden, { content_id: draftB });
      expect((await getContentItem(b.client, orgB.id, draftB))?.title).toBe('Rascunho secreto da Org B');
    });

    it('a member edits drafts of the organization, but not approved content', async () => {
      const html = await (await appFetch('/content', { jar: jarAinB })).text();
      expect(html).toContain('Rascunho secreto da Org B');
      expect(html).toContain(`href="${opened(draftB)}#content-${draftB}"`);
      expect(await (await appFetch(opened(draftB), { jar: jarAinB })).text()).toContain(`content-edit-${draftB}`);
      expect(await (await appFetch(opened(approvedB), { jar: jarAinB })).text()).not.toContain(`content-edit-${approvedB}`);

      const response = await submitForm(opened(draftB), jarAinB, editFields(draftB, { title: 'Revisado pelo membro' }), `content-edit-${draftB}`);
      expect(await response.text()).toContain('Rascunho salvo.');
      expect((await getContentItem(b.client, orgB.id, draftB))?.title).toBe('Revisado pelo membro');

      const hidden = (await readFormFields(opened(draftB), jarAinB, `content-edit-${draftB}`)).filter(([name]) => name !== 'content_id');
      const approved = await postForm(opened(draftB), jarAinB, hidden, editFields(approvedB, { title: 'Membro mexendo no aprovado' }));
      expect(await approved.text()).toContain('Este conteúdo não é mais um rascunho desta organização');
      expect((await getContentItem(b.client, orgB.id, approvedB))?.title).toBe('Aprovado da Org B');
    });

    it('regeneration only accepts drafts of the active strategy of the current organization', async () => {
      expect(redirectPath(await post('/api/content/regenerate', undefined, { contentId: draftA }))).toMatch(/^\/login/);
      expect((await post('/api/content/regenerate', jarA, { contentId: draftA }, 'https://evil.example.com')).status).toBe(403);
      expect((await post('/api/content/regenerate', jarA, { contentId: 'not-a-uuid' })).status).toBe(400);

      const other = await post('/api/content/regenerate', jarA, { contentId: draftB });
      expect(other.status).toBe(409);
      expect(await other.json()).toMatchObject({ code: 'not_regenerable' });

      const approved = await post('/api/content/regenerate', jarAinB, { contentId: approvedB });
      expect(approved.status).toBe(409);
      expect(await approved.json()).toMatchObject({ code: 'not_regenerable' });
      expect((await getContentItem(b.client, orgB.id, approvedB))?.title).toBe('Aprovado da Org B');
    });
  });
});
