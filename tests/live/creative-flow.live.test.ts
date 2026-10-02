// LIVE (PAID) — the Creative Engine end to end through the running app, with
// REAL calls: the brief (text model through the AI Router) and the image
// (OpenAI Images API), twice (v1 + a regeneration). Off by default; runs only
// with TEST_CREATIVE_GENERATION=1, the app running at TEST_APP_URL with an
// OpenAI key, test accounts and SUPABASE_SECRET_KEY:
//
//   TEST_CREATIVE_GENERATION=1 npx vitest run --config vitest.live.config.mts tests/live/creative-flow.live.test.ts
//
// Flow: content → "Gerar criativo" (POST /api/creatives, 202) → background
// generation → Storage + metadata → regenerate (v2) → history → choose v1 →
// edit the title → recompose v1 with the new title (v3, no image call, zero
// cost) → approve the creative (the page's own form) → approve the content →
// /content shows "Pronto para publicação". Costs are read back from
// ai_generations.
//
// Optional: TEST_CREATIVE_SOURCE_ORG=<organization id> copies that
// organization's Brand Brain (profile, active services) and one of its
// contents (TEST_CREATIVE_SOURCE_CONTENT=<content id>, default: its first
// post) into the test organization, so the run uses a real brand. Read with
// the service role; nothing is written to the source organization.
// TEST_CREATIVE_KEEP=1 keeps the test organization for a visual review (the
// next integration run deletes it).

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createService, EMPTY_BRAND_PROFILE, toBrandProfile, updateBrandProfile } from '@/lib/brand/repository';
import type { BrandProfile } from '@/lib/brand/types';
import { approveContent, insertContentDrafts, updateContentDraft } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { chooseCreative, getCreative, listContentCreatives } from '@/lib/creative/repository';
import { CREATIVES_BUCKET, signCreativeUrls } from '@/lib/creative/storage';
import type { Creative } from '@/lib/creative/types';
import type { ContentItem } from '@/lib/content/types';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import { activeStrategyInput, batch, TODAY, writtenDraft } from '../integration/content-fixtures';
import { appConfigured, appFetch, CookieJar, deleteOwnedOrganizations, env, postForm, readFormFields, signIn, submitForm } from '../integration/helpers';

type Client = SupabaseClient<Database>;

const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
const enabled = process.env.TEST_CREATIVE_GENERATION === '1' && appConfigured && Boolean(secretKey);
const GENERATION_TIMEOUT_MS = 280_000;

const FALLBACK_SOURCE = {
  organization: { name: 'Clínica Bem Viver', segment: 'Estética', city: 'Recife', description: 'Estética facial e corporal com atendimento acolhedor.' },
  profile: {
    ...EMPTY_BRAND_PROFILE,
    toneOfVoice: 'Acolhedor e próximo',
    audience: 'Mulheres de 30 a 50 anos que querem cuidar da pele.',
    colors: [{ hex: '#7c3aed', name: 'primária' }],
  } as BrandProfile,
  services: [{ name: 'Limpeza de pele', description: 'Limpeza profunda com extração.', price: null, active: true }],
  content: {
    format: 'post' as const,
    title: 'Pele bonita começa com rotina',
    topic: 'Rotina simples de cuidados diários',
    concept: 'Mostrar que poucos passos diários fazem diferença na pele.',
    caption: 'Três passos simples para começar hoje.',
    cta: 'Agende pelo direct',
    visualBrief: 'Ambiente claro de clínica, produtos de skincare e mãos aplicando creme.',
  },
};

async function waitUntilDone(jar: CookieJar, creativeId: string): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < GENERATION_TIMEOUT_MS) {
    const body = await (await appFetch(`/api/creatives/${creativeId}`, { jar })).json();
    if (body.status !== 'generating') return body.status as string;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  return 'generating';
}

describe.skipIf(!enabled)('LIVE (paid): creative flow through the app', () => {
  let a: Awaited<ReturnType<typeof signIn>>;
  let admin: Client;
  let org: Organization;
  let item: ContentItem;
  const jar = new CookieJar();
  const created: Creative[] = [];

  beforeAll(async () => {
    admin = createSupabaseClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
    a = await signIn(env.a);
    await deleteOwnedOrganizations(a.client, a.user.id);

    // The brand: a real organization's Brand Brain (read only), or a fictional clinic.
    let source = FALLBACK_SOURCE;
    const sourceOrg = process.env.TEST_CREATIVE_SOURCE_ORG;
    if (sourceOrg) {
      const [organization, profile, services, contents] = await Promise.all([
        admin.from('organizations').select('name, segment, city, description').eq('id', sourceOrg).single(),
        admin.from('brand_profiles').select('*').eq('organization_id', sourceOrg).single(),
        admin.from('services').select('name, description, price, active').eq('organization_id', sourceOrg).eq('active', true).limit(10),
        admin.from('content_items').select('id, type, title, topic, concept, caption, script, cta, visual_brief').eq('organization_id', sourceOrg),
      ]);
      if (organization.error || profile.error || services.error || contents.error) throw new Error('Could not read the source organization.');
      const wanted = process.env.TEST_CREATIVE_SOURCE_CONTENT;
      const content = contents.data.find((row) => (wanted ? row.id === wanted : row.type === 'post')) ?? contents.data[0];
      source = {
        organization: organization.data as typeof FALLBACK_SOURCE.organization,
        profile: toBrandProfile(profile.data),
        services: services.data as typeof FALLBACK_SOURCE.services,
        content: {
          format: content.type as 'post',
          title: content.title,
          topic: content.topic ?? content.title,
          concept: content.concept ?? '',
          caption: content.caption ?? '',
          cta: content.cta ?? '',
          visualBrief: content.visual_brief ?? '',
        },
      };
    }

    // "Org A …": the name the integration cleanup recognizes as a test organization.
    org = await createOrganization(a.client, {
      segment: source.organization.segment ?? undefined,
      city: source.organization.city ?? undefined,
      description: source.organization.description ?? undefined,
      name: `Org A Criativo ${source.organization.name}`.slice(0, 60),
    });
    await updateBrandProfile(a.client, org.id, source.profile);
    for (const service of source.services) await createService(a.client, org.id, service);
    const strategy = await activateStrategy(a.client, org.id, (await createStrategyDraft(a.client, org.id, activeStrategyInput('Estratégia live'))).id);
    [item] = await insertContentDrafts(
      a.client,
      org.id,
      strategy.id,
      batch([writtenDraft({ ...source.content, script: null, plannedDate: TODAY, pillar: 'Educação', objective: 'authority' })]),
    );

    await submitForm('/login', jar, { email: env.a.email, password: env.a.password });
    jar.set('autopilot_org', org.id);
  });

  afterAll(async () => {
    const summary = await Promise.all(created.map((creative) => getCreative(a.client, org.id, creative.id)));
    console.info(
      '[live] creatives',
      JSON.stringify(summary.map((c) => c && { version: c.version, status: c.status, model: c.model, quality: c.quality, costUsd: c.costUsd, durationMs: c.durationMs, fallbacks: c.fallbacks })),
    );
    if (process.env.TEST_CREATIVE_KEEP === '1') {
      console.info(`[live] kept organization ${org?.id} for review`);
      return;
    }
    if (admin && org) {
      const { data: files } = await admin.storage.from(CREATIVES_BUCKET).list(`${org.id}/${item.id}`, { limit: 100 });
      const paths = (files ?? []).map((file) => `${org.id}/${item.id}/${file.name}`);
      if (paths.length > 0) await admin.storage.from(CREATIVES_BUCKET).remove(paths);
    }
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
  });

  async function generate(sourceCreativeId?: string): Promise<Creative> {
    const response = await appFetch('/api/creatives', { jar, method: 'POST', body: JSON.stringify({ contentId: item.id, sourceCreativeId }) });
    expect(response.status).toBe(202);
    const { creativeId } = await response.json();
    // A double click while it runs is refused.
    expect((await appFetch('/api/creatives', { jar, method: 'POST', body: JSON.stringify({ contentId: item.id }) })).status).toBe(409);
    expect(await waitUntilDone(jar, creativeId)).toBe('ready');
    const creative = (await getCreative(a.client, org.id, creativeId))!;
    created.push(creative);
    return creative;
  }

  it(
    'generates a real image, stores it privately and records the cost',
    async () => {
      const v1 = await generate();
      expect(v1).toMatchObject({ version: 1, status: 'ready', isCurrent: true, provider: 'openai', mimeType: 'image/jpeg', width: 1024, height: 1280 });
      expect(v1.model).toMatch(/^gpt-image-2\.5-flare/);
      expect(v1.storagePath).toBe(`${org.id}/${item.id}/v1-${v1.id}.jpg`);
      expect(v1.costUsd).toBeGreaterThan(0);

      const url = (await signCreativeUrls(a.client, [v1.storagePath!])).get(v1.storagePath!)!;
      const file = Buffer.from(await (await fetch(url)).arrayBuffer());
      expect(await sharp(file).metadata()).toMatchObject({ format: 'jpeg', width: 1024, height: 1280, space: 'srgb' });

      const { data: generations } = await a.client.from('ai_generations').select('task, feature, provider, model, estimated_cost, status, duration_ms').eq('organization_id', org.id);
      expect(generations?.map((row) => row.task).sort()).toEqual(['creative_brief', 'image_generation']);
      console.info('[live] ai_generations v1', JSON.stringify(generations));
    },
    GENERATION_TIMEOUT_MS + 30_000,
  );

  it(
    'regenerates: v2 is added, v1 is kept',
    async () => {
      const v2 = await generate();
      const versions = await listContentCreatives(a.client, org.id, item.id);
      expect(versions.map((v) => [v.version, v.status, v.isCurrent])).toEqual([
        [1, 'ready', false],
        [2, 'ready', true],
      ]);
      expect(v2.storagePath).not.toBe(created[0].storagePath);
    },
    GENERATION_TIMEOUT_MS + 30_000,
  );

  it(
    'history, choose v1, recompose it with a new title (no image call), approve both: "Pronto para publicação"',
    async () => {
      const [v1] = created;
      await chooseCreative(a.client, org.id, v1.id);
      let html = await (await appFetch('/content', { jar })).text();
      expect(html).toContain('aria-label="Histórico de criativos"');
      expect(html).not.toContain('Pronto para publicação');

      // Only the title changes: v1 is out of date and is recomposed from its base image.
      const title = `${item.title} hoje`.slice(0, 90);
      item = await updateContentDraft(
        a.client,
        org.id,
        item.id,
        {
          title,
          topic: item.topic ?? '',
          concept: item.concept ?? '',
          objective: item.objective ?? 'authority',
          pillar: item.pillar ?? 'Educação',
          serviceId: item.serviceId,
          plannedDate: item.plannedDate,
          caption: item.caption,
          script: item.script,
          cta: item.cta,
          visualBrief: item.visualBrief,
        },
        { format: item.format },
      );
      html = await (await appFetch('/content', { jar })).text();
      expect(html).toContain('Recompor com o texto atual');
      const imagesBefore = await a.client.from('ai_generations').select('id', { count: 'exact', head: true }).eq('organization_id', org.id);

      const started = Date.now();
      const v3 = await generate(v1.id);
      console.info('[live] recompose', JSON.stringify({ durationMs: Date.now() - started, costUsd: v3.costUsd, byteSize: v3.byteSize }));
      expect(v3).toMatchObject({ version: 3, status: 'ready', isCurrent: true, costUsd: 0, model: v1.model, sourceFingerprint: creativeFingerprint(item) });
      expect(v3.brief?.recomposedFrom).toEqual({ creativeId: v1.id, version: 1 });
      expect(v3.brief?.textOverlay.headline).toBe(title);
      const imagesAfter = await a.client.from('ai_generations').select('id', { count: 'exact', head: true }).eq('organization_id', org.id);
      expect(imagesAfter.count).toBe(imagesBefore.count);

      const fields = await readFormFields('/content', jar, `creative-approve-${v3.id}`);
      expect((await postForm('/content', jar, fields, {})).status).toBe(200);
      expect((await getCreative(a.client, org.id, v3.id))?.status).toBe('approved');
      html = await (await appFetch('/content', { jar })).text();
      expect(html).not.toContain('Pronto para publicação');

      await approveContent(a.client, org.id, item.id, item.updatedAt);
      html = await (await appFetch('/content', { jar })).text();
      expect(html).toContain('Pronto para publicação');
    },
    GENERATION_TIMEOUT_MS + 30_000,
  );
});
