// Strategy Engine end-to-end over HTTP against the running app (TEST_APP_URL),
// which must be serving the current build (`npm run build && npx next start -p 3100`).
//
// - POST /api/strategy/generate: origin, session, role and Brand Brain
//   readiness run for real. A real generation (real model, costs a few cents)
//   only runs with TEST_STRATEGY_GENERATION=1 and an AI key in the app.
// - /strategy Server Actions (save, activate, discard) are posted like a
//   browser without JavaScript, including crafted requests a UI would never
//   send (member posting, another organization's strategy id).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { updateBrandProfile, EMPTY_BRAND_PROFILE } from '@/lib/brand/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import type { GeneratedStrategy } from '@/lib/strategy/engine';
import { createStrategyDraft, getActiveStrategy, getLatestDraft, listStrategies } from '@/lib/strategy/repository';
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

const REAL_GENERATION = process.env.TEST_STRATEGY_GENERATION === '1';
const DRAFT_FORM = 'strategy-draft-form';
const DISCARD_FORM = 'strategy-discard-form';

function generated(objective: string): GeneratedStrategy {
  return {
    plan: {
      objective,
      summary: 'Resumo.',
      pillars: [
        { name: 'Educação', description: '', percentage: 40, topics: ['Tema'], services: [] },
        { name: 'Bastidores', description: '', percentage: 30, topics: [], services: [] },
        { name: 'Conversão', description: '', percentage: 30, topics: [], services: [] },
      ],
      formats: { post: { share: 38, purpose: 'Feed' }, story: { share: 50, purpose: 'Stories' }, reel: { share: 12, purpose: 'Reels' } },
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
      brandCompleteness: 60,
      warnings: ['Aviso de teste.'],
      editedAt: null,
    },
  };
}

function draftFields(strategyId: string, overrides: FormFields = {}): FormFields {
  return {
    strategy_id: strategyId,
    objective: 'Objetivo revisado pelo dono',
    summary: 'Resumo revisado.',
    pillar_name: ['Educação', 'Bastidores', 'Ofertas'],
    pillar_description: ['Dúvidas.', '', 'Chamadas.'],
    pillar_percentage: ['50', '25', '25'],
    pillar_topics: ['Tema A\nTema B', '', ''],
    pillar_services: ['[]', '[]', '[]'],
    format_post_purpose: 'Feed',
    format_story_purpose: 'Stories',
    format_reel_purpose: 'Reels',
    intent: 'save',
    ...overrides,
  };
}

async function generate(jar: CookieJar | undefined, origin = env.appUrl) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin };
  if (jar) headers.cookie = jar.header();
  return fetch(`${env.appUrl}/api/strategy/generate`, { method: 'POST', headers, body: '{}', redirect: 'manual' });
}

describe.skipIf(!appConfigured)('App: Strategy Engine over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  const jarA = new CookieJar();
  /** A's session working in B's organization (as a member). */
  let jarAinB: CookieJar;

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Strategy App', segment: 'Estética', city: 'Recife', description: 'Clínica de estética.' });
    orgB = await createOrganization(b.client, { name: 'Org B Strategy App', segment: 'S', city: 'C', description: 'D' });
    const membership = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (membership.error) throw membership.error;

    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    jarA.set('autopilot_org', orgA.id);
    jarAinB = jarA.clone();
    jarAinB.set('autopilot_org', orgB.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('POST /api/strategy/generate guards', () => {
    it('requires a session', async () => {
      const response = await generate(undefined);
      expect(redirectPath(response)).toMatch(/^\/login/);
    });

    it('refuses cross-site requests', async () => {
      const response = await generate(jarA, 'https://evil.example.com');
      expect(response.status).toBe(403);
    });

    it('refuses members', async () => {
      const response = await generate(jarAinB);
      expect(response.status).toBe(403);
      expect(await listStrategies(b.client, orgB.id)).toEqual([]);
    });

    it('refuses while the Brand Brain does not say for whom the company works', async () => {
      const response = await generate(jarA);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'incomplete_brand', missing: ['audience'] });
      expect(await listStrategies(a.client, orgA.id)).toEqual([]);
    });

    it.skipIf(!REAL_GENERATION)(
      'generates a real strategy and saves it as a draft',
      async () => {
        await updateBrandProfile(a.client, orgA.id, {
          ...EMPTY_BRAND_PROFILE,
          audience: 'Mulheres de 30 a 50 anos em Recife que querem cuidar da pele.',
          toneOfVoice: 'Acolhedor e próximo',
          objectives: ['Vendas'],
          forbiddenWords: ['milagre'],
        });
        const response = await generate(jarA);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('ndjson');
        const events = (await response.text())
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { type: string; stage?: string; strategyId?: string; message?: string });
        const last = events.at(-1)!;
        expect(last, last.message).toMatchObject({ type: 'result' });
        expect(events.filter((event) => event.type === 'stage').map((event) => event.stage)).toEqual([
          'preparing',
          'planning',
          'validating',
          'saving',
        ]);

        const draft = await getLatestDraft(a.client, orgA.id);
        expect(draft?.id).toBe(last.strategyId);
        expect(draft?.pillars.length).toBeGreaterThanOrEqual(3);
        expect(draft?.pillars.reduce((sum, pillar) => sum + pillar.percentage, 0)).toBe(100);
        expect(JSON.stringify(draft).toLowerCase()).not.toContain('milagre');
        expect(await getActiveStrategy(a.client, orgA.id)).toBeNull();
        console.info('[strategy-app] generated', JSON.stringify({ objective: draft?.objective, pillars: draft?.pillars.map((p) => p.name), model: draft?.generation?.model }));
      },
      300_000,
    );
  });

  describe('/strategy page and Server Actions', () => {
    let draftA: string;
    let draftB: string;

    beforeAll(async () => {
      draftA = (await createStrategyDraft(a.client, orgA.id, generated('Rascunho da Org A'))).id;
      draftB = (await createStrategyDraft(b.client, orgB.id, generated('Rascunho secreto da Org B'))).id;
    });

    it('shows the draft for review to the owner', async () => {
      const html = await (await appFetch('/strategy', { jar: jarA })).text();
      expect(html).toContain('Rascunho da Org A');
      expect(html).toContain(DRAFT_FORM);
      expect(html).toContain('Ativar estratégia');
      expect(html).toContain('Aviso de teste.');
      expect(html).not.toContain('Rascunho secreto da Org B');
    });

    it('validates on the server and saves nothing when invalid', async () => {
      const response = await submitForm('/strategy', jarA, draftFields(draftA, { pillar_percentage: ['50', '25', '20'] }), DRAFT_FORM);
      expect(await response.text()).toContain('A soma dos percentuais precisa ser 100% (agora: 95%).');
      expect((await getLatestDraft(a.client, orgA.id))?.objective).toBe('Rascunho da Org A');
    });

    it('saves the reviewed draft', async () => {
      const response = await submitForm('/strategy', jarA, draftFields(draftA), DRAFT_FORM);
      expect(await response.text()).toContain('Rascunho salvo.');
      const draft = await getLatestDraft(a.client, orgA.id);
      expect(draft).toMatchObject({ id: draftA, status: 'draft', objective: 'Objetivo revisado pelo dono' });
      expect(draft?.pillars.map((pillar) => [pillar.name, pillar.percentage, pillar.topics])).toEqual([
        ['Educação', 50, ['Tema A', 'Tema B']],
        ['Bastidores', 25, []],
        ['Ofertas', 25, []],
      ]);
      expect(draft?.formats.story).toEqual({ share: 50, purpose: 'Stories' });
      expect(draft?.generation?.editedAt).toBeTruthy();
    });

    it("the owner of A cannot touch B's draft through A's organization", async () => {
      const response = await submitForm('/strategy', jarA, draftFields(draftB, { objective: 'Invadido' }), DRAFT_FORM);
      expect(await response.text()).toContain('Este rascunho não está mais disponível');
      expect((await getLatestDraft(b.client, orgB.id))?.objective).toBe('Rascunho secreto da Org B');
    });

    it('a member sees the draft read-only and is refused by the server', async () => {
      const html = await (await appFetch('/strategy', { jar: jarAinB })).text();
      expect(html).toContain('Rascunho secreto da Org B');
      expect(html).toContain('somente proprietários e administradores podem gerá-la');
      expect(html).not.toContain(DRAFT_FORM);

      // Action fields captured from A's own page, replayed as a member of B.
      const hidden = (await readFormFields('/strategy', jarA, DRAFT_FORM)).filter(([name]) => name !== 'strategy_id');
      for (const intent of ['save', 'activate']) {
        const response = await postForm('/strategy', jarAinB, hidden, draftFields(draftB, { objective: 'Do membro', intent }));
        expect(await response.text()).toContain('Somente proprietários e administradores podem alterar a estratégia.');
      }
      const discardHidden = (await readFormFields('/strategy', jarA, DISCARD_FORM)).filter(([name]) => name !== 'strategy_id');
      const discard = await postForm('/strategy', jarAinB, discardHidden, { strategy_id: draftB });
      expect(await discard.text()).toContain('Somente proprietários e administradores podem alterar a estratégia.');

      expect(await getLatestDraft(b.client, orgB.id)).toMatchObject({ id: draftB, objective: 'Rascunho secreto da Org B', status: 'draft' });
    });

    it('activates the reviewed draft', async () => {
      await submitForm('/strategy', jarA, draftFields(draftA, { intent: 'activate', objective: 'Objetivo final' }), DRAFT_FORM);
      const active = await getActiveStrategy(a.client, orgA.id);
      expect(active).toMatchObject({ id: draftA, status: 'active', objective: 'Objetivo final' });
      expect(await getLatestDraft(a.client, orgA.id)).toBeNull();

      const html = await (await appFetch('/strategy', { jar: jarA })).text();
      expect(html).toContain('ESTRATÉGIA ATIVA');
      expect(html).toContain('Objetivo final');
      const dashboard = await (await appFetch('/dashboard', { jar: jarA })).text();
      expect(dashboard).toContain('Objetivo final');
    });

    it('discards a draft, keeping the active strategy', async () => {
      const draft = await createStrategyDraft(a.client, orgA.id, generated('Para descartar'));
      await submitForm('/strategy', jarA, {}, DISCARD_FORM);
      expect(await getLatestDraft(a.client, orgA.id)).toBeNull();
      const all = await listStrategies(a.client, orgA.id);
      expect(all.find((strategy) => strategy.id === draft.id)?.status).toBe('archived');
      expect((await getActiveStrategy(a.client, orgA.id))?.id).toBe(draftA);
    });
  });
});
