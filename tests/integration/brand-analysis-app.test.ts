// "Preencher com IA" end-to-end over HTTP against the running app (TEST_APP_URL),
// which must be serving the current build (`npm run build && npx next start -p 3100`).
//
// - POST /api/brand/analysis: origin, session, role, input and SSRF checks run
//   for real. The full analysis (real website + real model) only runs when
//   TEST_BRAND_ANALYSIS_URL is set and the app has an AI provider key; without
//   any key the endpoint must answer "not configured" — and never save anything.
// - Approval: the approveBrandSuggestion Server Action is posted like a
//   browser without JavaScript (its id comes from the build's
//   server-reference-manifest), with the data a user reviewed and edited.

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

const ANALYSIS_SITE = process.env.TEST_BRAND_ANALYSIS_URL ?? '';

/** Id of a Brand Brain Server Action in the current build, or null without a build. */
function brandActionId(exportedName: string): string | null {
  const path = resolve('.next/server/server-reference-manifest.json');
  if (!existsSync(path)) return null;
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    node: Record<string, { filename?: string; exportedName?: string }>;
  };
  const entry = Object.entries(manifest.node).find(
    ([, value]) => value.filename === 'app/(app)/brand/actions.ts' && value.exportedName === exportedName,
  );
  return entry?.[0] ?? null;
}

/**
 * The review form only exists after an analysis (client state), so there is no
 * server-rendered form to copy. The manual Brand Brain form uses the same
 * useActionState wiring: copy its hidden React fields and point them at the
 * approve action, exactly what the browser would post.
 */
async function approveFields(jar: CookieJar, actionId: string): Promise<[string, string][]> {
  const hidden = await readFormFields('/brand', jar, 'brand-brain-form');
  let replaced = false;
  const fields = hidden.map(([name, value]): [string, string] => {
    if (/^\$ACTION_\d+:0$/.test(name)) {
      replaced = true;
      return [name, JSON.stringify({ ...JSON.parse(value), id: actionId })];
    }
    return [name, value];
  });
  if (!replaced) throw new Error('Unexpected Server Action form encoding: update approveFields().');
  return fields;
}

async function analyze(jar: CookieJar | undefined, body: unknown, origin = env.appUrl) {
  const headers: Record<string, string> = { 'content-type': 'application/json', origin };
  if (jar) headers.cookie = jar.header();
  return fetch(`${env.appUrl}/api/brand/analysis`, {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    redirect: 'manual',
  });
}

/** What the user approved after reviewing (and editing) the suggestion. */
const reviewed: FormFields = {
  name: 'Org A Análise IA',
  segment: 'Estética',
  city: 'Recife/PE',
  description: 'Clínica de estética facial e corporal.',
  tone_of_voice: 'Acolhedor — editado na revisão',
  audience: 'Mulheres de 30 a 50 anos',
  persona_name: 'Ana',
  persona_description: 'Profissional sem tempo',
  persona_pains: ['Pouco tempo'],
  persona_desires: ['Pele saudável'],
  objectives: ['Vendas'],
  differentials: ['Atendimento humanizado'],
  forbidden_words: [],
  brand_context: 'Clínica familiar fundada em 2012.',
  color_hex: ['#7C3AED'],
  color_name: ['cor do tema do site'],
  logo_url: 'https://cdn.example.com/bem-viver.png',
  // Three suggested services; the user kept #0 and #2 (and edited #2's price).
  service_name: ['Limpeza de pele', 'Serviço que o usuário desmarcou', 'Drenagem linfática'],
  service_description: ['', '', 'Sessão de 50 minutos'],
  service_price: ['150,00', '', '99,90'],
  service_include: ['0', '2'],
};

describe.skipIf(!appConfigured)('App: Preencher com IA', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgA: Organization;
  let orgB: Organization;
  const jarA = new CookieJar();
  const approveId = brandActionId('approveBrandSuggestion');

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Análise', segment: 'S', city: 'C', description: 'D' });
    orgB = await createOrganization(b.client, { name: 'Org B Análise', segment: 'S', city: 'C', description: 'D' });
    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    jarA.set('autopilot_org', orgA.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('/brand', () => {
    it('offers "Preencher com IA" and keeps the manual form', async () => {
      const html = await (await appFetch('/brand', { jar: jarA })).text();
      expect(html).toContain('Preencher com IA');
      expect(html).toContain('Deixe o Autopilot analisar sua empresa e preencher seu perfil automaticamente.');
      expect(html).toContain('Preencher manualmente');
      expect(html).toContain('id="brand-brain-form"');
      expect(html).toContain('Salvar Brand Brain');
    });
  });

  describe('POST /api/brand/analysis', () => {
    it('refuses cross-site requests and requests without a session', async () => {
      expect((await analyze(jarA, { website: 'https://example.com.br' }, 'https://evil.example.com')).status).toBe(403);
      const anonymous = await analyze(undefined, { website: 'https://example.com.br' });
      expect(anonymous.status).toBeGreaterThanOrEqual(300);
      expect(anonymous.status).toBeLessThan(400);
      expect(anonymous.headers.get('location')).toContain('/login');
    });

    it('rejects malicious and internal URLs before any network access', async () => {
      for (const website of [
        'http://localhost:3000',
        'http://127.0.0.1',
        'http://169.254.169.254/latest/meta-data/',
        'http://metadata.google.internal/',
        'http://10.0.0.1',
        'http://[::1]/',
        'file:///etc/passwd',
        'https://user:pass@example.com.br',
      ]) {
        const response = await analyze(jarA, { website });
        expect(response.status, website).toBe(400);
        const body = await response.json();
        expect(body.fieldErrors.website, website).toBeTruthy();
      }
    });

    it('rejects arbitrary payloads', async () => {
      expect((await analyze(jarA, 'não é json')).status).toBe(400);
      expect((await analyze(jarA, { website: ['https://a.com.br'] })).status).toBe(400);
      expect((await analyze(jarA, { website: 'https://a.com.br', notes: 'x'.repeat(30_000) })).status).toBe(413);
    });

    it('analysis alone never changes the Brand Brain', async () => {
      const before = toBrandProfile(await getBrandProfile(a.client, orgA.id));
      const response = await analyze(jarA, { website: 'https://example.com.br' });
      if (response.status === 503) {
        // No AI provider key on the app: the router has no route, and the feature says so
        // instead of failing obscurely — without naming keys or providers to the client.
        const body = await response.json();
        expect(body.code).toBe('not_configured');
        expect(JSON.stringify(body)).not.toMatch(/API_KEY|anthropic|openai|google|gemini|claude/i);
      } else {
        expect(response.headers.get('content-type')).toContain('ndjson');
        await response.text();
      }
      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id))).toEqual(before);
      expect(await listServices(a.client, orgA.id)).toEqual([]);
    });

    it.skipIf(!ANALYSIS_SITE)('analyzes a real website and streams every stage (TEST_BRAND_ANALYSIS_URL)', async () => {
      const response = await analyze(jarA, { website: ANALYSIS_SITE, instagram: '@perfil_teste' });
      expect(response.status).toBe(200);
      const events = (await response.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(events.filter((e) => e.type === 'stage').map((e) => e.stage)).toEqual([
        'preparing',
        'researching',
        'extracting',
        'building',
        'finalizing',
      ]);
      const result = events.at(-1);
      expect(result.type).toBe('result');
      expect(result.suggestion.sources.instagram).toEqual({ handle: 'perfil_teste', accessed: false });
      for (const service of result.suggestion.services) expect(['website', 'user']).toContain(service.source);
      // Still nothing saved.
      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id)).toneOfVoice).toBeNull();
    }, 150_000);
  });

  describe.skipIf(!approveId)('approval (approveBrandSuggestion)', () => {
    it('invalid review data saves nothing', async () => {
      const fields = await approveFields(jarA, approveId!);
      const response = await postForm('/brand', jarA, fields, { ...reviewed, city: '', service_include: ['0', '7'] });
      // The action ran and refused the data (a 500 would also "save nothing").
      expect(response.status).toBe(200);
      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id)).toneOfVoice).toBeNull();
      expect(await listServices(a.client, orgA.id)).toEqual([]);
    });

    it('saves exactly what the user approved; the data is there after reloading', async () => {
      const fields = await approveFields(jarA, approveId!);
      const response = await postForm('/brand', jarA, fields, { ...reviewed, organization_id: orgB.id });
      expect(response.status).toBe(200);

      const { data: organization } = await a.client.from('organizations').select('*').eq('id', orgA.id).single();
      expect(organization).toMatchObject({
        name: 'Org A Análise IA',
        segment: 'Estética',
        city: 'Recife/PE',
        description: 'Clínica de estética facial e corporal.',
      });
      expect(toBrandProfile(await getBrandProfile(a.client, orgA.id))).toEqual({
        toneOfVoice: 'Acolhedor — editado na revisão',
        audience: 'Mulheres de 30 a 50 anos',
        persona: { name: 'Ana', description: 'Profissional sem tempo', pains: ['Pouco tempo'], desires: ['Pele saudável'] },
        objectives: ['Vendas'],
        differentials: ['Atendimento humanizado'],
        forbiddenWords: [],
        context: 'Clínica familiar fundada em 2012.',
        colors: [{ hex: '#7C3AED', name: 'cor do tema do site' }],
        logoUrl: 'https://cdn.example.com/bem-viver.png',
      });
      expect(await listServices(a.client, orgA.id)).toMatchObject([
        { name: 'Limpeza de pele', price: 150, description: null, active: true },
        { name: 'Drenagem linfática', price: 99.9, description: 'Sessão de 50 minutos', active: true },
      ]);

      // The tampered organization_id was ignored.
      expect((await getBrandProfile(b.client, orgB.id))?.tone_of_voice).toBeNull();

      const html = await (await appFetch('/brand', { jar: jarA })).text();
      for (const text of ['Org A Análise IA', 'Acolhedor — editado na revisão', 'Drenagem linfática', '#7C3AED']) {
        expect(html).toContain(text);
      }
    });

    it('approving again does not duplicate services', async () => {
      const fields = await approveFields(jarA, approveId!);
      await postForm('/brand', jarA, fields, reviewed);
      expect((await listServices(a.client, orgA.id)).map((s) => s.name)).toEqual(['Limpeza de pele', 'Drenagem linfática']);
    });
  });

  describe('member and other organizations', () => {
    beforeAll(async () => {
      const membership = await b.client
        .from('organization_members')
        .insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
      if (membership.error) throw membership.error;
    });

    it('a member does not see "Preencher com IA" and cannot run an analysis', async () => {
      const jar = jarA.clone();
      jar.set('autopilot_org', orgB.id);
      const html = await (await appFetch('/brand', { jar })).text();
      expect(html).toContain('Org B Análise');
      expect(html).not.toContain('Preencher com IA');

      const response = await analyze(jar, { website: 'https://example.com.br' });
      expect(response.status).toBe(403);
      expect((await response.json()).message).toContain('Somente proprietários e administradores');
    });

    it.skipIf(!approveId)('a member replaying the approve action is refused', async () => {
      const fields = await approveFields(jarA, approveId!); // captured as owner of A
      const jar = jarA.clone();
      jar.set('autopilot_org', orgB.id);
      const response = await postForm('/brand', jar, fields, { ...reviewed, name: 'Org B hack' });
      expect(response.status).toBe(200); // refused by the action, not by a crash
      const { data } = await b.client.from('organizations').select('name').eq('id', orgB.id).single();
      expect(data?.name).toBe('Org B Análise');
      expect(await listServices(b.client, orgB.id)).toEqual([]);
    });

    it("the user of B cannot analyze or approve into A's organization", async () => {
      const jarB = new CookieJar();
      await submitForm('/login', jarB, { email: env.b.email, password: env.b.password });
      jarB.set('autopilot_org', orgA.id); // not a member of A: ignored, B's own organization is used
      const response = await analyze(jarB, { website: 'http://127.0.0.1/' });
      expect(response.status).toBe(400); // reached validation as owner of B, not as anything in A
      const html = await (await appFetch('/brand', { jar: jarB })).text();
      expect(html).toContain('Org B Análise');
      expect(html).not.toContain('Org A Análise IA');
    });
  });
});
