// Creative Engine: presets and image sizes, image model catalog and cost, the
// OpenAI image adapter (fake fetch), the image service records, the planner
// (exact overlay text, claims, fallbacks, fingerprint), brief validation, the
// image prompt, "ready to publish", the pipeline with fakes (success, failures,
// retry, recompose), real composition with sharp + next/og, logo loading and
// the limiter. No network, no model, no database, no cost.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { deleteAccount } from '@/lib/account/deletion';
import { AIError } from '@/lib/ai/errors';
import type { AiGenerationRecord } from '@/lib/ai/generations';
import { createGenerationLimiter } from '@/lib/ai/limiter';
import { estimateImageCostUsd, findImageModel, IMAGE_MODEL_CATALOG, imageSizeError } from '@/lib/ai/image/models';
import { createGoogleImageProvider } from '@/lib/ai/image/providers/google';
import { createOpenAIImageProvider } from '@/lib/ai/image/providers/openai';
import { createImageService, IMAGE_TASK } from '@/lib/ai/image/service';
import type { ImageProvider, ImageRequest } from '@/lib/ai/image/types';
import type { AIService } from '@/lib/ai/service';
import { buildBrandContext, type BrandContextSource } from '@/lib/brand/context';
import { EMPTY_BRAND_PROFILE } from '@/lib/brand/repository';
import { FrameCarousel, frameIndexAt, swipeDirection } from '@/components/creative/frame-carousel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { composeCreative, headlineSize, readableOn } from '@/lib/creative/compose';
import { creativeErrorCode, CreativeError, creativeErrorMessage } from '@/lib/creative/errors';
import { loadLogo } from '@/lib/creative/logo';
import { creativeFingerprint, planCreative, validBrandColors } from '@/lib/creative/planner';
import { CREATIVE_PRESETS, presetForFormat } from '@/lib/creative/presets';
import { buildBriefUserMessage, buildImagePrompt, IMAGE_PROMPT_RULES } from '@/lib/creative/prompt';
import { publishingReadiness } from '@/lib/creative/readiness';
import { isStaleGeneration, toCreative, type CreativeRow } from '@/lib/creative/repository';
import type { BriefModelOutput } from '@/lib/creative/schema';
import { recomposedBrief, runCreativeJob, type CreativeDeps, type CreativeJob } from '@/lib/creative/service';
import { creativePaths, previewPathOf, removeOrganizationCreativeFiles } from '@/lib/creative/storage';
import type { CreativeBrief } from '@/lib/creative/types';
import { validateBrief } from '@/lib/creative/validation';
import { buildCreativeViews } from '@/lib/creative/view';
import { FetchPageError } from '@/lib/research/safe-fetch';

// -----------------------------------------------------------------------------
// Fixtures
// -----------------------------------------------------------------------------

const SOURCE: BrandContextSource = {
  organization: { id: 'org-1', name: 'Clínica Bem Viver', segment: 'Estética', city: 'Recife', description: 'Estética facial e corporal.' },
  profile: {
    ...EMPTY_BRAND_PROFILE,
    audience: 'Mulheres de 30 a 50 anos.',
    toneOfVoice: 'Acolhedor',
    forbiddenWords: ['milagre'],
    colors: [
      { hex: '#7C3AED', name: 'primária' },
      { hex: '#fff', name: 'fundo' },
      { hex: 'roxo', name: 'inválida' },
    ],
    logoUrl: 'https://bemviver.com.br/logo.png',
  },
  services: [{ id: 's1', name: 'Limpeza de pele', description: null, price: 150, active: true }],
  settings: { autonomy_level: 'assisted', posting_frequency: { posts: 3, stories: 4, reels: 1 } },
};
const context = (profile: Partial<BrandContextSource['profile']> = {}) => buildBrandContext({ ...SOURCE, profile: { ...SOURCE.profile, ...profile } });

const POST: { format: string; title: string; cta: string | null } = { format: 'post', title: 'Pele bonita começa com rotina', cta: 'Agende pelo direct' };

const MODEL_BRIEF: BriefModelOutput = {
  visual_concept: 'A calm skincare ritual at a bright clinic.',
  subject: 'Hands applying a gentle facial cream.',
  environment: 'Minimal treatment room with plants.',
  composition: 'Subject in the upper half, calm lower third.',
  mood: 'Serene and welcoming',
  lighting: 'Soft window light, golden hour.',
  style: 'Photographic',
  color_palette: ['#7c3aed', '#123456'],
  text_overlay: 'headline_cta',
  text_position: 'bottom',
  typography_guidance: 'Título em destaque, alto contraste.',
  logo_usage: 'corner',
  negative_constraints: ['cluttered background', 'price tag of 50%'],
  frames: [],
};

const plan = (overrides: Partial<typeof POST> = {}, profile: Partial<BrandContextSource['profile']> = {}) => planCreative({ ...POST, ...overrides }, context(profile));
const brief = (output: Partial<BriefModelOutput> = {}, p = plan()) => validateBrief({ ...MODEL_BRIEF, ...output }, p, context());

// -----------------------------------------------------------------------------
// Presets and image models
// -----------------------------------------------------------------------------

describe('presets and image models', () => {
  it('every preset is a size the Images API accepts, in the Instagram ratios', () => {
    for (const preset of Object.values(CREATIVE_PRESETS)) {
      expect(imageSizeError(preset), preset.id).toBeNull();
      const ratio = preset.width / preset.height;
      expect(ratio, preset.id).toBeCloseTo(preset.aspectRatio === '4:5' ? 0.8 : 0.5625, 3);
    }
    expect(CREATIVE_PRESETS.feed_portrait).toMatchObject({ width: 1024, height: 1280 });
    expect(CREATIVE_PRESETS.story).toMatchObject({ width: 1008, height: 1792 });
    expect(CREATIVE_PRESETS.reel_cover).toMatchObject({ width: 1008, height: 1792 });
  });

  it('maps formats to presets; carousel has none (incompatible format)', () => {
    expect(presetForFormat('post')?.id).toBe('feed_portrait');
    expect(presetForFormat('story')?.id).toBe('story');
    expect(presetForFormat('reel')?.id).toBe('reel_cover');
    expect(presetForFormat('carousel')).toBeNull();
    expect(() => planCreative({ format: 'carousel', title: 'x', cta: null }, context())).toThrow(CreativeError);
  });

  it('rejects sizes the Images API does not accept', () => {
    expect(imageSizeError({ width: 1080, height: 1350 })).toMatch(/multiples of 16/);
    expect(imageSizeError({ width: 512, height: 512 })).toMatch(/total pixels/);
    expect(imageSizeError({ width: 1024, height: 3840 })).toMatch(/1:3/);
    expect(imageSizeError({ width: 4096, height: 2048 })).toMatch(/3840/);
  });

  it('knows the documented models and prices them per token', () => {
    // OpenAI first by default: Gemini image models have no free tier, so a
    // Google key without billing must never be picked ahead of OpenAI.
    // IMAGE_PROVIDER_ORDER=google,openai opts into preferring Gemini.
    expect(IMAGE_MODEL_CATALOG.map((model) => model.id)).toEqual([
        'gpt-image-2.5-flare',
        'gpt-image-2.5-sunburst',
            'gemini-2.5-flash-image',
        'gemini-3-pro-image',
    ]);
    // 1,000 text in ($5/M) + 0 image in + 4,000 out ($30/M) = 0.005 + 0.12
    expect(estimateImageCostUsd('gpt-image-2.5-flare', { textInputTokens: 1000, imageInputTokens: 0, outputTokens: 4000 })).toBe(0.125);
    // Gemini flash-image: 1,290 output tokens at $30/M = 0.0387 (~$0.039/image).
    expect(estimateImageCostUsd('gemini-2.5-flash-image', { textInputTokens: 0, imageInputTokens: 0, outputTokens: 1290 })).toBe(0.0387);
    // Gemini pro-image: 1,290 output tokens at $120/M = 0.1548.
    expect(estimateImageCostUsd('gemini-3-pro-image', { textInputTokens: 0, imageInputTokens: 0, outputTokens: 1290 })).toBe(0.1548);
    expect(estimateImageCostUsd('unknown-model', { textInputTokens: 1, imageInputTokens: 0, outputTokens: 1 })).toBeNull();
    expect(estimateImageCostUsd('gpt-image-2.5-flare', null)).toBeNull();
  });
});

// -----------------------------------------------------------------------------
// OpenAI image adapter and image service
// -----------------------------------------------------------------------------

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('OpenAI image adapter (fake fetch)', () => {
  const request: ImageRequest = { model: 'gpt-image-2.5-flare', prompt: 'A plant.', size: { width: 1024, height: 1280 }, quality: 'medium' };

  it('calls the Images API with the documented body and decodes the image', async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      jsonResponse(200, {
        output_format: 'jpeg',
        data: [{ b64_json: PNG_1PX.toString('base64') }],
        usage: { input_tokens: 60, output_tokens: 4160, input_tokens_details: { text_tokens: 60, image_tokens: 0 } },
      }),
    );
    const provider = createOpenAIImageProvider({ apiKey: 'sk-test', fetchImpl });
    const result = await provider.generateImage(request);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/images/generations');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-image-2.5-flare',
      prompt: 'A plant.',
      size: '1024x1280',
      quality: 'medium',
      output_format: 'jpeg',
      output_compression: 95,
      n: 1,
    });
    expect(result.image.equals(PNG_1PX)).toBe(true);
    expect(result.mimeType).toBe('image/jpeg');
    expect(result.usage).toEqual({ textInputTokens: 60, imageInputTokens: 0, outputTokens: 4160 });
    // The key is never a property of the adapter.
    expect(JSON.stringify(provider)).not.toContain('sk-test');
  });

  it('maps provider failures to AIError codes', async () => {
    const run = (status: number, body: unknown) =>
      createOpenAIImageProvider({ apiKey: 'k', fetchImpl: async () => jsonResponse(status, body) }).generateImage(request);
    await expect(run(400, { error: { code: 'moderation_blocked', message: 'blocked' } })).rejects.toMatchObject({ code: 'refused' });
    await expect(run(401, { error: { code: 'invalid_api_key' } })).rejects.toMatchObject({ code: 'not_configured' });
    await expect(run(429, { error: { code: 'rate_limit_exceeded' } })).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(run(500, {})).rejects.toMatchObject({ code: 'provider_error' });
    await expect(run(200, { data: [] })).rejects.toMatchObject({ code: 'invalid_output' });
  });
});

describe('Google image adapter (fake fetch)', () => {
  const request: ImageRequest = { model: 'gemini-2.5-flash-image', prompt: 'A plant.', size: { width: 1024, height: 1280 }, quality: 'medium' };

  it('calls generateContent with the documented body and decodes the image', async () => {
    const fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      jsonResponse(200, {
        candidates: [
          {
            content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_1PX.toString('base64') } }] },
          },
        ],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 1290 },
      }),
    );
    const provider = createGoogleImageProvider({ apiKey: 'g-test', fetchImpl });
    const result = await provider.generateImage(request);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('g-test');
    expect(JSON.parse(String(init.body))).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'A plant.' }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '4:5' } },
    });
    expect(result.image.equals(PNG_1PX)).toBe(true);
    expect(result.mimeType).toBe('image/png');
    expect(result.usage).toEqual({ textInputTokens: 120, imageInputTokens: 0, outputTokens: 1290 });
    // The key is never a property of the adapter.
    expect(JSON.stringify(provider)).not.toContain('g-test');
  });

  it('maps provider failures to AIError codes', async () => {
    const run = (status: number, body: unknown) =>
      createGoogleImageProvider({ apiKey: 'k', fetchImpl: async () => jsonResponse(status, body) }).generateImage(request);
    await expect(run(401, { error: { code: 401, status: 'UNAUTHENTICATED' } })).rejects.toMatchObject({ code: 'not_configured' });
    await expect(run(429, { error: { code: 429, status: 'RESOURCE_EXHAUSTED' } })).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(run(200, { candidates: [] })).rejects.toMatchObject({ code: 'invalid_output' });
    await expect(run(200, { candidates: [{ content: { parts: [{ text: 'no image here' }] } }] })).rejects.toMatchObject({ code: 'invalid_output' });
  });
});
function fakeImageProvider(behavior: Buffer | Error = PNG_1PX, id: ImageProvider['id'] = 'openai'): ImageProvider & { calls: ImageRequest[] } {
  const calls: ImageRequest[] = [];
  return {
    id,
    calls,
    async generateImage(request) {
      calls.push(request);
      if (behavior instanceof Error) throw behavior;
      return { image: behavior, mimeType: 'image/jpeg', model: request.model, usage: { textInputTokens: 100, imageInputTokens: 0, outputTokens: 1000 } };
    },
  };
}

describe('image service', () => {
  const context0 = { organizationId: 'org-1', userId: 'user-1', feature: 'creative_generation', metadata: { creative_id: 'c1' } };

  it('routes standard → flare (medium) and high → sunburst (high), and records each call with its cost', async () => {
    const records: AiGenerationRecord[] = [];
    const provider = fakeImageProvider();
    const service = createImageService({ providers: [provider], recorder: { record: (entry) => void records.push(entry) } });

    const standard = await service.generate({ purpose: 'standard', prompt: 'p', size: { width: 1024, height: 1280 }, context: context0 });
    const high = await service.generate({ purpose: 'high', prompt: 'p', size: { width: 1008, height: 1792 }, context: context0 });

    expect(provider.calls.map((call) => [call.model, call.quality])).toEqual([
      ['gpt-image-2.5-flare', 'medium'],
      ['gpt-image-2.5-sunburst', 'high'],
    ]);
    expect(standard.costUsd).toBe(0.0305);
    expect(high.model).toBe('gpt-image-2.5-sunburst');
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      task: IMAGE_TASK,
      feature: 'creative_generation',
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      status: 'success',
      costUsd: 0.0305,
      usage: { inputTokens: 100, outputTokens: 1000 },
      metadata: { creative_id: 'c1', size: '1024x1280', quality: 'medium', purpose: 'standard' },
    });
  });

  it('routes to OpenAI by default, to Gemini with IMAGE_PROVIDER_ORDER=google,openai', async () => {
    const google = fakeImageProvider(PNG_1PX, 'google');
    const openai = fakeImageProvider(PNG_1PX, 'openai');
    // Default (no env): OpenAI first, even with Google configured — Gemini
    // image models have no free tier, so a Google key without billing must
    // not be picked ahead of the provider that has credit.
    const byDefault = createImageService({ providers: [google, openai], recorder: { record: () => undefined } });
    expect(byDefault.plan('standard')?.id).toBe('gpt-image-2.5-flare');
    expect(byDefault.plan('high')?.id).toBe('gpt-image-2.5-sunburst');
    const defaultStandard = await byDefault.generate({ purpose: 'standard', prompt: 'p', size: { width: 1024, height: 1280 }, context: context0 });
    expect(defaultStandard).toMatchObject({ provider: 'openai', model: 'gpt-image-2.5-flare' });

    // Opt-in: IMAGE_PROVIDER_ORDER=google,openai prefers Gemini.
    const preferGoogle = createImageService({ providers: [google, openai], providerOrder: ['google', 'openai'], recorder: { record: () => undefined } });
    expect(preferGoogle.plan('standard')?.id).toBe('gemini-2.5-flash-image');
    expect(preferGoogle.plan('high')?.id).toBe('gemini-3-pro-image');
    const standard = await preferGoogle.generate({ purpose: 'standard', prompt: 'p', size: { width: 1024, height: 1280 }, context: context0 });
    const high = await preferGoogle.generate({ purpose: 'high', prompt: 'p', size: { width: 1008, height: 1792 }, context: context0 });
    expect(standard).toMatchObject({ provider: 'google', model: 'gemini-2.5-flash-image' });
    expect(high).toMatchObject({ provider: 'google', model: 'gemini-3-pro-image' });

    // No Google provider configured: OpenAI still serves, even with the opt-in.
    const onlyOpenai = createImageService({ providers: [openai], providerOrder: ['google', 'openai'], recorder: { record: () => undefined } });
    expect(onlyOpenai.plan('standard')?.id).toBe('gpt-image-2.5-flare');
    expect(onlyOpenai.plan('high')?.id).toBe('gpt-image-2.5-sunburst');
  });

  it('records failures and refuses without a provider or with an invalid size', async () => {
    const records: AiGenerationRecord[] = [];
    const failing = createImageService({ providers: [fakeImageProvider(new AIError('refused'))], recorder: { record: (entry) => void records.push(entry) } });
    await expect(failing.generate({ purpose: 'standard', prompt: 'p', size: { width: 1024, height: 1280 }, context: context0 })).rejects.toMatchObject({ code: 'refused' });
    expect(records[0]).toMatchObject({ status: 'error', errorCode: 'refused', costUsd: null });

    const none = createImageService({ providers: [] });
    expect(none.plan('standard')).toBeNull();
    await expect(none.generate({ purpose: 'standard', prompt: 'p', size: { width: 1024, height: 1280 }, context: context0 })).rejects.toMatchObject({
      code: 'no_provider_available',
    });
    const service = createImageService({ providers: [fakeImageProvider()] });
    await expect(service.generate({ purpose: 'standard', prompt: 'p', size: { width: 1000, height: 1250 }, context: context0 })).rejects.toThrow(/Invalid image size/);
  });
});

// -----------------------------------------------------------------------------
// Planner, brief validation, prompts
// -----------------------------------------------------------------------------

describe('creative planner', () => {
  it('uses the content text verbatim, the valid brand colors and the logo', () => {
    const result = plan();
    expect(result).toMatchObject({ preset: 'feed_portrait', width: 1024, height: 1280, aspectRatio: '4:5', logoUrl: 'https://bemviver.com.br/logo.png' });
    expect(result.overlay).toEqual({ headline: 'Pele bonita começa com rotina', body: null, cta: 'Agende pelo direct' });
    expect(result.brandColors).toEqual(['#7c3aed', '#ffffff']);
    expect(result.fallbacks).toEqual([]);
    expect(validBrandColors([{ hex: '#ABC' }, { hex: 'nope' }, { hex: '#abc' }])).toEqual(['#aabbcc']);
  });

  it('never draws a commercial claim the Brand Brain does not state (price, phone, promotion…)', () => {
    const priced = plan({ title: 'Limpeza de pele por R$ 99 só hoje', cta: 'Ligue (81) 99999-0000' });
    expect(priced.overlay).toEqual({ headline: null, body: null, cta: null });
    expect(priced.fallbacks).toEqual(expect.arrayContaining(['headline_claim_removed', 'cta_claim_removed']));
    // The price the Brand Brain states is allowed.
    expect(plan({ title: 'Limpeza de pele por R$ 150' }).overlay.headline).toBe('Limpeza de pele por R$ 150');
  });

  it('records neutral fallbacks: no colors, no logo, long text, emoji', () => {
    const bare = plan({}, { colors: [], logoUrl: null });
    expect(bare.brandColors).toEqual([]);
    expect(bare.logoUrl).toBeNull();
    expect(bare.fallbacks).toEqual(['brand_colors_missing', 'logo_missing']);

    expect(plan({ title: 'x'.repeat(91) }).fallbacks).toContain('headline_too_long');
    // A long title with sentences is split headline/body, never dropped.
    const long = plan({
      title: 'Uma landing page apresenta uma oferta com um objetivo definido. Antes de montar a página, é preciso saber qual ação o visitante deve realizar.',
    });
    expect(long.overlay.headline).toBe('Uma landing page apresenta uma oferta com um objetivo definido.');
    expect(long.overlay.body).toBe('Antes de montar a página, é preciso saber qual ação o visitante deve realizar.');
    expect(long.fallbacks).toContain('headline_split');
    expect(plan({ cta: 'y'.repeat(49) }).overlay.cta).toBeNull();
    const emoji = plan({ title: 'Pele bonita ✨ começa hoje' });
    expect(emoji.overlay.headline).toBe('Pele bonita começa hoje');
    expect(emoji.fallbacks).toContain('headline_emoji_removed');
  });

  it('fingerprints the text on the image (format, title, CTA)', () => {
    const base = creativeFingerprint(POST);
    expect(base).toMatch(/^[0-9a-f]{32}$/);
    expect(creativeFingerprint({ ...POST, title: ` ${POST.title}  ` })).toBe(base);
    expect(creativeFingerprint({ ...POST, title: 'Outro título' })).not.toBe(base);
    expect(creativeFingerprint({ ...POST, cta: null })).not.toBe(base);
    expect(creativeFingerprint({ ...POST, format: 'story' })).not.toBe(base);
  });
});

describe('brief validation', () => {
  it('keeps closed sets, brand colors only and the exact overlay text', () => {
    const result = brief();
    expect(result).toMatchObject({
      version: 1,
      format: 'post',
      preset: 'feed_portrait',
      style: 'photographic',
      colorPalette: ['#7c3aed'],
      textOverlay: { mode: 'headline_cta', position: 'bottom', headline: 'Pele bonita começa com rotina', cta: 'Agende pelo direct' },
      logoUsage: 'corner',
      negativeConstraints: ['cluttered background'],
    });
    expect(result.warnings).toContain('color_palette: cores fora do Brand Brain ignoradas');
    // "golden hour" is lighting, not a schedule.
    expect(result.lighting).toBe('Soft window light, golden hour.');
  });

  it('removes sentences that could put text, numbers or offers in the image', () => {
    const result = brief({
      visual_concept: 'A calm ritual. A sign reading 50% off on the wall. Big headline at the top.',
      environment: 'Clinic at R$ 99 per session.',
      mood: 'Miracle results',
    });
    expect(result.visualConcept).toBe('A calm ritual.');
    expect(result.environment).toBe('A simple setting coherent with the subject');
    expect(result.warnings.join(' ')).toMatch(/visual_concept: 2 frases removidas/);
    // Brand Brain forbidden word ("milagre") is matched in Portuguese text.
    expect(brief({ mood: 'Um milagre de calma' }).mood).toBe('Warm and professional');
    expect(brief({ style: '3D render', subject: 'A 3D render of a cream jar.' }).subject).toBe('A 3D render of a cream jar.');
  });

  it('never asks for text the plan does not have, nor a logo the brand does not have', () => {
    expect(brief({ text_overlay: 'headline_cta' }, plan({ cta: null })).textOverlay).toMatchObject({ mode: 'headline', cta: null });
    expect(brief({ text_overlay: 'headline' }, plan({ title: 'R$ 10 de desconto' })).textOverlay).toMatchObject({ mode: 'none', headline: null });
    expect(brief({}, plan({}, { logoUrl: null })).logoUsage).toBe('none');
    // The brief remembers which Brand Brain logo it was composed with.
    expect(brief().logoSource).toBe('https://bemviver.com.br/logo.png');
    expect(brief({}, plan({}, { logoUrl: null })).logoSource).toBeNull();
    expect(brief({ color_palette: [] }, plan({}, { colors: [] })).colorPalette).toEqual([]);
    expect(brief({ text_position: 'TOP' }).textOverlay.position).toBe('top');
  });

  it('the concept and the subject stand in for each other; without both the brief fails', () => {
    const noSubject = brief({ subject: 'Price tag with 20% off.' });
    expect(noSubject.subject).toBe(noSubject.visualConcept);
    expect(noSubject.warnings).toContain('subject: substituído pelo conceito');
    expect(() => brief({ visual_concept: 'A sign with 50% off.', subject: 'Price tag with 20% off.' })).toThrow(CreativeError);
  });

  it('keeps a scene that only mentions the frame ratio or the reserved text area (real answer that used to fail)', () => {
    // Answer of the model (2026-10-02, live run) whose only concept sentence ended with a text-area clause.
    const real = brief({
      visual_concept:
        'A clean business process scene that suggests diagnosing an operational problem before defining software scope, using three blank checklist-style panels to represent routine, difficulty point, and key need, with a calm corporate feel and room for a headline overlay.',
      subject: 'Three blank memo cards or floating panels arranged as a simple checklist concept, with subtle office props around them.',
      composition: 'Vertical 4:5 framing, subject centered in the lower half, with a clean open area in the top portion reserved for the headline; balanced, editorial layout.',
      environment: 'Neutral office-style background with soft desk elements, muted surfaces, and enough empty space for later text overlay.',
    });
    expect(real.visualConcept).toBe(
      'A clean business process scene that suggests diagnosing an operational problem before defining software scope, using three blank checklist-style panels to represent routine, difficulty point, and key need, with a calm corporate feel.',
    );
    expect(real.composition).toBe('Vertical framing, subject centered in the lower half, with a clean open area in the top portion kept calm; balanced, editorial layout.');
    expect(real.environment).toBe('Neutral office-style background with soft desk elements, muted surfaces.');
    const prompt = buildImagePrompt(real);
    expect(prompt).not.toMatch(/headline|room for|4:5 framing/i);
    // A real request for text in the scene is still removed.
    expect(brief({ composition: 'Subject centered. A big headline in bold letters at the top.' }).composition).toBe('Subject centered.');
  });
});

describe('prompts', () => {
  it('builds the image prompt only from the validated brief, with the no-text rules and the text band', () => {
    const prompt = buildImagePrompt(brief());
    for (const rule of IMAGE_PROMPT_RULES) expect(prompt).toContain(rule);
    expect(prompt).toContain('vertical 4:5 frame');
    expect(prompt).toContain('64% to 95% of the height');
    expect(prompt).toContain('#7c3aed');
    // The exact text is applied afterwards: the image model never receives it.
    expect(prompt).not.toContain('Pele bonita');
    expect(prompt).not.toContain('Agende');

    const story = buildImagePrompt(validateBrief({ ...MODEL_BRIEF, text_position: 'top' }, planCreative({ ...POST, format: 'story' }, context()), context()));
    expect(story).toContain('vertical 9:16 frame');
    expect(story).toContain('14% to 40% of the height');
  });

  it('marks the inputs of the brief prompt as data', () => {
    const message = buildBriefUserMessage({
      context: context(),
      plan: plan(),
      content: { format: 'post', pillar: 'Educação', objective: 'authority', topic: 't', concept: 'c', title: POST.title, caption: 'x'.repeat(2000), script: null, cta: POST.cta, visualBrief: null, serviceName: null },
    });
    expect(message).toContain('<brand_context>');
    expect(message).toContain('"hasLogo": true');
    expect(message).toMatch(/x{700}…/);
  });
});

// -----------------------------------------------------------------------------
// Ready to publish
// -----------------------------------------------------------------------------

describe('publishing readiness', () => {
  const fingerprint = creativeFingerprint(POST);
  const approvedCreative = { status: 'approved' as const, sourceFingerprint: fingerprint };

  it('content approved + current creative approved (same text) = ready', () => {
    const result = publishingReadiness({ contentStatus: 'approved', contentFingerprint: fingerprint, creative: approvedCreative });
    expect(result.ready).toBe(true);
    expect(result.missing).toEqual([]);
    expect(publishingReadiness({ contentStatus: 'scheduled', contentFingerprint: fingerprint, creative: approvedCreative }).ready).toBe(true);
  });

  it('content not approved = not ready', () => {
    const result = publishingReadiness({ contentStatus: 'draft', contentFingerprint: fingerprint, creative: approvedCreative });
    expect(result.ready).toBe(false);
    expect(result.missing).toEqual(['Aprovar o conteúdo (texto)']);
  });

  it('creative not approved (or missing, or out of date) = not ready', () => {
    expect(publishingReadiness({ contentStatus: 'approved', contentFingerprint: fingerprint, creative: { status: 'ready', sourceFingerprint: fingerprint } }).missing).toEqual([
      'Aprovar o criativo atual',
    ]);
    expect(publishingReadiness({ contentStatus: 'approved', contentFingerprint: fingerprint, creative: null }).missing).toEqual(['Gerar e aprovar um criativo']);
    expect(publishingReadiness({ contentStatus: 'approved', contentFingerprint: 'other', creative: approvedCreative }).missing).toEqual([
      'Recompor o criativo com o texto atual do conteúdo',
    ]);
  });
});

// -----------------------------------------------------------------------------
// Pipeline with fakes
// -----------------------------------------------------------------------------

function fakeAI(output: BriefModelOutput | Error = MODEL_BRIEF): AIService & { calls: number } {
  const service = {
    calls: 0,
    plan: () => ({ task: 'creative_brief' as const, complexity: 'standard' as const, candidates: [], unavailable: [] }),
    async generateStructured() {
      service.calls++;
      if (output instanceof Error) throw output;
      return { output, provider: 'openai' as const, model: 'gpt-6-luna', requestedModel: 'gpt-6-luna', usage: null, costUsd: 0.0005, attempts: [] };
    },
  };
  return service as unknown as AIService & { calls: number };
}

const COMPOSED = { finals: [Buffer.from('final')], bases: [Buffer.from('base')], previews: [Buffer.from('preview')], width: 1024, height: 1280, byteSize: 5 };

function deps(overrides: Partial<CreativeDeps> = {}) {
  const store = { complete: vi.fn(async () => undefined), fail: vi.fn(async () => undefined) };
  const files = { upload: vi.fn(async () => undefined), download: vi.fn(async () => Buffer.from('stored-base')), remove: vi.fn(async () => undefined) };
  const images = createImageService({ providers: [fakeImageProvider()] });
  const all: CreativeDeps = {
    ai: fakeAI(),
    images,
    store,
    files,
    loadLogo: vi.fn(async () => ({ ok: true as const, image: Buffer.from('logo') })),
    compose: vi.fn(async () => COMPOSED),
    ...overrides,
  };
  return { deps: all, store: (overrides.store ?? store) as typeof store, files: (overrides.files ?? files) as typeof files };
}

const JOB: CreativeJob = {
  creative: { id: '11111111-1111-4111-8111-111111111111', organizationId: 'org-1', contentId: 'content-1', version: 2 },
  plan: plan(),
  context: context(),
  content: { format: 'post', pillar: 'Educação', objective: 'authority', topic: 't', concept: 'c', title: POST.title, caption: 'legenda', script: null, cta: POST.cta, visualBrief: null, serviceName: null },
  quality: 'standard',
  userId: 'user-1',
};

describe('creative pipeline', () => {
  it('brief → image → logo → compose → storage → ready, with tenant paths, cost and fingerprint', async () => {
    const { deps: d, store, files } = deps();
    const result = await runCreativeJob(JOB, d);

    expect(result).toEqual({ status: 'ready', costUsd: 0.031 });
    const paths = creativePaths({ organizationId: 'org-1', contentId: 'content-1', version: 2, id: JOB.creative.id });
    expect(paths.final).toBe(`org-1/content-1/v2-${JOB.creative.id}.jpg`);
    expect(paths.base).toBe(`org-1/content-1/v2-${JOB.creative.id}-base.jpg`);
    expect(previewPathOf(paths.final)).toBe(paths.preview);
    expect(files.upload).toHaveBeenCalledWith(paths, COMPOSED);
    expect(d.compose).toHaveBeenCalledWith(expect.objectContaining({ images: [PNG_1PX], logo: Buffer.from('logo') }));
    const [creativeArg, done] = store.complete.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(creativeArg).toEqual(JOB.creative);
    expect(done).toMatchObject({
      storagePath: paths.final,
      baseStoragePath: paths.base,
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      quality: 'medium',
      costUsd: 0.031,
      sourceFingerprint: JOB.plan.fingerprint,
      briefVersion: 1,
      fallbacks: [],
    });
    expect(done.prompt).toContain('Absolutely no text');
    expect(store.fail).not.toHaveBeenCalled();
  });

  it('a logo that cannot be loaded never blocks the generation: recorded as a fallback', async () => {
    const { deps: d, store } = deps({ loadLogo: vi.fn(async () => ({ ok: false as const, fallback: 'logo_unavailable' as const })) });
    expect((await runCreativeJob(JOB, d)).status).toBe('ready');
    const done = (store.complete.mock.calls[0] as unknown as [unknown, { fallbacks: string[]; brief: CreativeBrief }])[1];
    expect(done.fallbacks).toEqual(['logo_unavailable']);
    expect(done.brief.logoUsage).toBe('none');
    expect(d.compose).toHaveBeenCalledWith(expect.objectContaining({ logo: null }));
  });

  it('a failed image is recorded with its code and what was already spent; nothing is uploaded', async () => {
    const { deps: d, store, files } = deps({ images: createImageService({ providers: [fakeImageProvider(new AIError('provider_error'))] }) });
    expect(await runCreativeJob(JOB, d)).toEqual({ status: 'failed', errorCode: 'image_failed' });
    expect(files.upload).not.toHaveBeenCalled();
    expect(store.fail).toHaveBeenCalledWith(JOB.creative.id, expect.objectContaining({ errorCode: 'image_failed', costUsd: 0.0005 }));
    expect((store.fail.mock.calls[0] as unknown as [string, { prompt: string | null }])[1].prompt).toContain('Absolutely no text');
  });

  it('maps refusals, brief failures and storage failures; removes uploaded files when saving fails', async () => {
    const refused = deps({ images: createImageService({ providers: [fakeImageProvider(new AIError('refused'))] }) });
    expect(await runCreativeJob(JOB, refused.deps)).toEqual({ status: 'failed', errorCode: 'refused' });

    const briefFailed = deps({ ai: fakeAI(new AIError('all_providers_failed', { attempts: [{ provider: 'openai', model: 'x', code: 'invalid_output' }] })) });
    expect(await runCreativeJob(JOB, briefFailed.deps)).toEqual({ status: 'failed', errorCode: 'brief_failed' });

    const uploadFailed = deps({ files: { upload: vi.fn(async () => Promise.reject(new Error('storage down'))), download: vi.fn(), remove: vi.fn(async () => undefined) } });
    expect(await runCreativeJob(JOB, uploadFailed.deps)).toEqual({ status: 'failed', errorCode: 'storage_failed' });
    expect(uploadFailed.files.remove).not.toHaveBeenCalled();

    const completeFailed = deps({ store: { complete: vi.fn(async () => Promise.reject(new Error('db down'))), fail: vi.fn(async () => undefined) } });
    expect(await runCreativeJob(JOB, completeFailed.deps)).toEqual({ status: 'failed', errorCode: 'storage_failed' });
    expect(completeFailed.files.remove).toHaveBeenCalledTimes(1);
  });

  it('stops at its deadline and records a timeout', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('deadline', 'TimeoutError'));
    const { deps: d, store } = deps({ signal: controller.signal, ai: fakeAI(Object.assign(new Error('aborted'), { name: 'AbortError' })) });
    expect(await runCreativeJob(JOB, d)).toEqual({ status: 'failed', errorCode: 'timeout' });
    expect(store.fail).toHaveBeenCalledWith(JOB.creative.id, expect.objectContaining({ errorCode: 'timeout' }));
  });

  it('retry after a failure is a new run of the same pipeline (a new version), which can succeed', async () => {
    const failing = deps({ images: createImageService({ providers: [fakeImageProvider(new AIError('timeout'))] }) });
    expect((await runCreativeJob(JOB, failing.deps)).status).toBe('failed');
    const retry = deps();
    expect((await runCreativeJob({ ...JOB, creative: { ...JOB.creative, version: 3 } }, retry.deps)).status).toBe('ready');
    expect((retry.store.complete.mock.calls[0] as unknown as [unknown, { storagePath: string }])[1].storagePath).toContain('/v3-');
  });

  it('recompose reuses the base image and brief with the current text: no model call, no image cost', async () => {
    const ai = fakeAI();
    const provider = fakeImageProvider();
    const sourceBrief = brief();
    const { deps: d, store, files } = deps({ ai, images: createImageService({ providers: [provider] }) });
    const newPlan = plan({ title: 'Rotina noturna simples' });
    const result = await runCreativeJob(
      {
        ...JOB,
        plan: newPlan,
        source: { id: 'source-id', version: 1, baseStoragePath: 'org-1/content-1/v1-source-id-base.jpg', brief: sourceBrief, provider: 'openai', model: 'gpt-image-2.5-flare', quality: 'medium' },
      },
      d,
    );
    expect(result).toEqual({ status: 'ready', costUsd: 0 });
    expect(ai.calls).toBe(0);
    expect(provider.calls).toHaveLength(0);
    expect(files.download).toHaveBeenCalledWith('org-1/content-1/v1-source-id-base.jpg');
    const done = (store.complete.mock.calls[0] as unknown as [unknown, { brief: CreativeBrief; prompt: string | null; sourceFingerprint: string; model: string }])[1];
    expect(done.brief.textOverlay.headline).toBe('Rotina noturna simples');
    expect(done.brief.recomposedFrom).toEqual({ creativeId: 'source-id', version: 1 });
    expect(done.prompt).toBeNull();
    expect(done.model).toBe('gpt-image-2.5-flare');
    expect(done.sourceFingerprint).toBe(newPlan.fingerprint);
    expect(done.brief.logoSource).toBe('https://bemviver.com.br/logo.png');

    // Only the logo changed: recomposing applies the Brand Brain's current logo, still without a model call.
    const newLogo = plan({}, { logoUrl: 'https://bemviver.com.br/logo-2026.png' });
    expect(recomposedBrief(sourceBrief, newLogo, { id: 'x', version: 1 })).toMatchObject({ logoUsage: 'corner', logoSource: 'https://bemviver.com.br/logo-2026.png' });
    expect(recomposedBrief(sourceBrief, plan({}, { logoUrl: null }), { id: 'x', version: 1 })).toMatchObject({ logoUsage: 'none', logoSource: null });

    expect(recomposedBrief(sourceBrief, plan({ cta: null }), { id: 'x', version: 1 }).textOverlay).toMatchObject({ mode: 'headline', cta: null });
    const noSource = deps();
    expect(await runCreativeJob({ ...JOB, source: { id: 's', version: 1, baseStoragePath: null, brief: null, provider: null, model: null, quality: null } }, noSource.deps)).toEqual({
      status: 'failed',
      errorCode: 'not_recomposable',
    });
  });

  it('error codes and messages', () => {
    expect(creativeErrorCode(new AIError('no_provider_available'), 'image')).toBe('not_configured');
    expect(creativeErrorCode(new AIError('rate_limited'), 'image')).toBe('busy');
    expect(creativeErrorCode(new Error('x'), 'compose')).toBe('compose_failed');
    expect(creativeErrorMessage('nonsense')).toBe(creativeErrorMessage('unexpected'));
  });
});

// -----------------------------------------------------------------------------
// Rows
// -----------------------------------------------------------------------------

describe('creative rows', () => {
  const row: CreativeRow = {
    id: 'c1',
    organization_id: 'org-1',
    content_id: 'content-1',
    version: 1,
    status: 'generating',
    is_current: false,
    preset: 'feed_portrait',
    width: null,
    height: null,
    mime_type: null,
    storage_path: null,
    base_storage_path: null,
    byte_size: null,
    provider: null,
    model: null,
    quality: null,
    prompt: null,
    brief: { not: 'a brief' },
    brief_version: null,
    cost_usd: '0.031000' as unknown as number,
    duration_ms: null,
    error_code: null,
    fallbacks: [],
    source_fingerprint: null,
    approved_by: null,
    approved_at: null,
    created_by: null,
    created_at: new Date(Date.now() - 9 * 60 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
    completed_at: null,
  };

  it('/content view: signed URLs per version, stale text, changed logo and dead generations', async () => {
    const signed: string[][] = [];
    const client = {
      storage: {
        from: () => ({
          createSignedUrls: async (paths: string[]) => {
            signed.push(paths);
            return { data: paths.map((path) => ({ path, signedUrl: `https://signed.test/${path}`, error: null })), error: null };
          },
        }),
      },
    } as unknown as Parameters<typeof buildCreativeViews>[0];
    const item = { id: 'content-1', status: 'draft' as const, ...POST };
    const readyRow = (id: string, version: number, logoSource: string | null | undefined, fingerprint = creativeFingerprint(POST)): CreativeRow => {
      const paths = creativePaths({ organizationId: 'org-1', contentId: 'content-1', version, id });
      const stored = { ...brief(), logoSource } as Record<string, unknown>;
      if (logoSource === undefined) delete stored.logoSource;
      return {
        ...row,
        id,
        version,
        status: 'ready',
        is_current: version === 1,
        storage_path: paths.final,
        base_storage_path: paths.base,
        brief: stored as unknown as CreativeRow['brief'],
        source_fingerprint: fingerprint,
        created_at: new Date().toISOString(),
      };
    };
    const versions = [
      readyRow('c1', 1, 'https://bemviver.com.br/logo.png'),
      readyRow('c2', 2, 'https://bemviver.com.br/old-logo.png', 'f'.repeat(32)),
      readyRow('c3', 3, undefined),
      { ...row, id: 'c4', version: 4 },
    ].map(toCreative);

    const views = await buildCreativeViews(client, [item], new Map([['content-1', versions]]), 'https://bemviver.com.br/logo.png');
    const view = views.get('content-1')!;
    expect(view.versions.map((v) => [v.version, v.stale, v.logoOutdated])).toEqual([
      [1, false, false],
      [2, true, true],
      // Written before the brief recorded its logo: never flagged.
      [3, false, false],
      [4, false, false],
    ]);
    expect(view.versions[0].previewUrl).toBe(`https://signed.test/${previewPathOf(versions[0].storagePath!)}`);
    expect(signed).toHaveLength(1);
    // A generation that stopped without a word is shown as failed (timeout).
    expect(view.versions[3]).toMatchObject({ status: 'failed', errorCode: 'timeout', imageUrl: null });
    expect(view.readiness.ready).toBe(false);
  });

  it('parses tolerantly (numeric cost as string, malformed brief) and detects dead generations', () => {
    const creative = toCreative(row);
    expect(creative.costUsd).toBe(0.031);
    expect(creative.brief).toBeNull();
    expect(isStaleGeneration(creative)).toBe(true);
    expect(isStaleGeneration({ status: 'generating', createdAt: new Date().toISOString() })).toBe(false);
    expect(isStaleGeneration({ status: 'ready', createdAt: row.created_at })).toBe(false);
  });
});

// -----------------------------------------------------------------------------
// Composition (real sharp + next/og) and logo
// -----------------------------------------------------------------------------

async function solid(width: number, height: number, color: string, format: 'jpeg' | 'png' = 'jpeg', alpha = false) {
  const image = sharp({ create: { width, height, channels: alpha ? 4 : 3, background: alpha ? { r: 20, g: 20, b: 20, alpha: 0 } : color } });
  if (alpha) {
    const mark = await sharp({ create: { width: Math.round(width / 2), height: Math.round(height / 2), channels: 4, background: color } }).png().toBuffer();
    return image.composite([{ input: mark, left: Math.round(width / 4), top: Math.round(height / 4) }]).png().toBuffer();
  }
  return format === 'png' ? image.png().toBuffer() : image.jpeg().toBuffer();
}

describe('composition', () => {
  it('produces an sRGB JPEG at the preset size, a JPEG base and a small preview, with text and a real logo', async () => {
    const generated = await solid(1024, 1280, '#3b82f6');
    const logo = await solid(400, 160, '#111111', 'png', true);
    const result = await composeCreative({ images: [generated], brief: brief(), logo });

    const final = await sharp(result.finals[0]).metadata();
    expect(final).toMatchObject({ format: 'jpeg', width: 1024, height: 1280, space: 'srgb' });
    expect(final.icc).toBeDefined();
    expect(result.byteSize).toBe(result.finals[0].length);
    expect(await sharp(result.bases[0]).metadata()).toMatchObject({ format: 'jpeg', width: 1024, height: 1280 });
    expect(await sharp(result.previews[0]).metadata()).toMatchObject({ format: 'jpeg', width: 540 });

    // Text and logo changed the image: the final is not the base.
    const [baseStats, finalStats] = await Promise.all([sharp(result.bases[0]).stats(), sharp(result.finals[0]).stats()]);
    expect(Math.abs(baseStats.channels[2].mean - finalStats.channels[2].mean)).toBeGreaterThan(1);
  }, 30_000);

  it('resizes any generated size to the preset (story) and works without text or logo', async () => {
    const generated = await solid(900, 1600, '#10b981', 'png');
    const storyPlan = planCreative({ format: 'story', title: 'x'.repeat(95), cta: null }, context({ logoUrl: null }));
    const result = await composeCreative({ images: [generated], brief: validateBrief(MODEL_BRIEF, storyPlan, context()), logo: null });
    expect(await sharp(result.finals[0]).metadata()).toMatchObject({ format: 'jpeg', width: 1008, height: 1792 });
  }, 30_000);

  it('picks readable text colors and smaller type for longer headlines', () => {
    expect(readableOn('#ffffff')).toBe('#0b0b0e');
    expect(readableOn('#1e1b4b')).toBe('#ffffff');
    expect(headlineSize('Curto', 1000)).toBeGreaterThan(headlineSize('x'.repeat(80), 1000));
  });
});

describe('logo loading', () => {
  it('accepts a real raster image and records why a logo is skipped otherwise', async () => {
    const png = await solid(120, 60, '#000000', 'png');
    expect(await loadLogo('https://x.com.br/logo.png', { fetchLogo: async () => ({ body: png }) })).toMatchObject({ ok: true });
    expect(await loadLogo('https://x.com.br/logo.svg', { fetchLogo: async () => Promise.reject(new FetchPageError('not_image')) })).toEqual({
      ok: false,
      fallback: 'logo_unsupported',
    });
    expect(await loadLogo('https://x.com.br/logo.png', { fetchLogo: async () => Promise.reject(new FetchPageError('timeout')) })).toEqual({
      ok: false,
      fallback: 'logo_unavailable',
    });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40"/></svg>');
    expect(await loadLogo('https://x.com.br/logo', { fetchLogo: async () => ({ body: svg }) })).toEqual({ ok: false, fallback: 'logo_unsupported' });
    expect(await loadLogo('https://x.com.br/logo', { fetchLogo: async () => ({ body: Buffer.from('not an image') }) })).toEqual({ ok: false, fallback: 'logo_unsupported' });
    const tiny = await solid(8, 8, '#000000', 'png');
    expect(await loadLogo('https://x.com.br/logo', { fetchLogo: async () => ({ body: tiny }) })).toEqual({ ok: false, fallback: 'logo_unsupported' });
  });

  it('a private address is never fetched (SSRF protection of the shared fetcher)', async () => {
    expect(await loadLogo('http://127.0.0.1/logo.png')).toEqual({ ok: false, fallback: 'logo_unavailable' });
    expect(await loadLogo('http://169.254.169.254/latest/meta-data')).toEqual({ ok: false, fallback: 'logo_unavailable' });
  });
});

// -----------------------------------------------------------------------------
// Limiter and secrets
// -----------------------------------------------------------------------------

describe('creative files of a deleted organization', () => {
  /** A fake Storage bucket: folder → names, listed in pages like Supabase Storage. */
  function fakeAdmin(tree: Record<string, string[]>, { failRemove = false } = {}) {
    const removed: string[] = [];
    const bucket = {
      list: async (folder: string, { limit, offset }: { limit: number; offset: number }) => ({
        data: (tree[folder] ?? []).slice(offset, offset + limit).map((name) => ({ name })),
        error: null,
      }),
      remove: async (paths: string[]) => {
        if (failRemove) return { data: null, error: new Error('storage down') };
        removed.push(...paths);
        return { data: [], error: null };
      },
    };
    const from = vi.fn(() => bucket);
    return { admin: { storage: { from } } as unknown as Parameters<typeof removeOrganizationCreativeFiles>[0], removed, from };
  }

  it("removes every file under the organization's folder, page by page", async () => {
    const many = Array.from({ length: 1001 }, (_, i) => `v${i + 1}-x.jpg`);
    const { admin, removed, from } = fakeAdmin({ 'org-1': ['content-1', 'content-2'], 'org-1/content-1': many, 'org-1/content-2': ['v1-y.jpg', 'v1-y-base.jpg'], 'org-2/content-9': ['v1-z.jpg'] });
    await removeOrganizationCreativeFiles(admin, 'org-1');
    expect(from).toHaveBeenCalledWith('creatives');
    expect(removed).toHaveLength(1003);
    expect(removed).toContain('org-1/content-1/v1001-x.jpg');
    expect(removed).toContain('org-1/content-2/v1-y-base.jpg');
    expect(removed.every((path) => path.startsWith('org-1/'))).toBe(true);
  });

  it('a Storage failure is logged, never thrown (the organization is already gone)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { admin } = fakeAdmin({ 'org-1': ['content-1'], 'org-1/content-1': ['v1-x.jpg'] }, { failRemove: true });
    await expect(removeOrganizationCreativeFiles(admin, 'org-1')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('deleting the account removes the creative files of each organization it deleted', async () => {
    let memberReads = 0;
    const query = (result: unknown) => {
      const chain: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'delete', 'in']) chain[method] = () => chain;
      chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
      return chain;
    };
    const client = {
      from: (table: string) =>
        table === 'organization_members'
          ? query({ data: memberReads++ === 0 ? [{ organization: { id: 'org-1', name: 'Org 1', owners: [{ user_id: 'u1' }] } }] : [], error: null })
          : query({ data: [{ id: 'org-1' }], error: null }),
    } as unknown as Parameters<typeof deleteAccount>[0];
    const { admin, removed } = fakeAdmin({ 'org-1': ['content-1'], 'org-1/content-1': ['v1-x.jpg', 'v1-x-base.jpg', 'v1-x-preview.jpg'] });
    const deleteUser = vi.fn(async () => ({ error: null }));
    Object.assign(admin, { auth: { admin: { deleteUser } } });

    await deleteAccount(client, admin, 'u1');
    expect(removed).toEqual(['org-1/content-1/v1-x.jpg', 'org-1/content-1/v1-x-base.jpg', 'org-1/content-1/v1-x-preview.jpg']);
    expect(deleteUser).toHaveBeenCalledWith('u1');
  });
});

describe('creative limiter', () => {
  it('allows a few generations at once per organization, within the window budget', () => {
    const limiter = createGenerationLimiter({ max: 4, concurrency: 2, now: () => 0 });
    const first = limiter.acquire('org')!;
    const second = limiter.acquire('org')!;
    expect(limiter.acquire('org')).toBeNull(); // two running
    expect(limiter.acquire('other-org')).not.toBeNull();
    first();
    first(); // releasing twice frees one slot only
    const third = limiter.acquire('org')!;
    expect(third).not.toBeNull();
    expect(limiter.acquire('org')).toBeNull(); // two running again
    second();
    const fourth = limiter.acquire('org')!;
    expect(fourth).not.toBeNull();
    third();
    fourth();
    expect(limiter.acquire('org')).toBeNull(); // 4 started in the window
  });
});

const ROOT = join(__dirname, '..', '..');
function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(ROOT, dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(relative(ROOT, path));
    return /\.(ts|tsx)$/.test(name) ? [relative(ROOT, path).replace(/\\/g, '/')] : [];
  });
}
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('image keys and backend writes never reach the client', () => {
  it('image providers, the image server and the creative backend modules are server-only', () => {
    const serverOnly = [
      ...sourceFiles('lib/ai/image/providers'),
      'lib/ai/image/server.ts',
      'lib/creative/server.ts',
      'lib/creative/compose.tsx',
      'lib/creative/logo.ts',
    ];
    for (const path of serverOnly) expect(read(path), path).toMatch(/^import 'server-only';$/m);
  });

  it('client components import no image/creative backend module', () => {
    const client = ['app', 'components', 'lib'].flatMap(sourceFiles).filter((path) => /^['"]use client['"]/m.test(read(path)));
    for (const path of client) {
      expect(read(path), path).not.toMatch(/@\/lib\/ai\/image\/(server|service|providers)|@\/lib\/creative\/(server|service|storage|compose|logo|repository)|@\/lib\/supabase\/admin/);
    }
  });
});

describe('story sequence creative', () => {
  const SCRIPT =
    'Quem agenda pelo WhatsApp conhece essa correria.\n---\nCom agendamento online, o cliente escolhe sozinho.\nTu só confirma o horário.\n---\nHoje tu agenda como? Responde ao story.';
  const storyContent = { format: 'story', title: 'Quem agenda pelo WhatsApp conhece essa correria.', cta: 'Chama no Direct', script: SCRIPT };

  it('plans one frame per screen: headline + body, CTA only on the last screen', () => {
    const result = planCreative(storyContent, context());
    expect(result.frames).toEqual([
      { headline: 'Quem agenda pelo WhatsApp conhece essa correria.', body: null, cta: null },
      { headline: 'Com agendamento online, o cliente escolhe sozinho.', body: 'Tu só confirma o horário.', cta: null },
      { headline: 'Hoje tu agenda como? Responde ao story.', body: null, cta: 'Chama no Direct' },
    ]);
    expect(result.overlay).toEqual(result.frames[0]);
  });

  it('a screen written as one long paragraph keeps its text: first sentence is the headline, the rest the body', () => {
    const script = [
      'Uma landing page apresenta uma oferta ou serviço com um objetivo definido. Antes de escolher as informações da página, é preciso saber qual ação o visitante deve realizar.',
      'A chamada principal precisa deixar claro o que acontece depois do clique. Quando o próximo passo não está definido, a página pode reunir informações sem indicar o caminho para avançar.',
      'Com a ação definida, título, descrição e botão passam a trabalhar na mesma direção. Assim, o visitante entende o que a empresa oferece e sabe como seguir.',
    ].join('\n---\n');
    const result = planCreative({ ...storyContent, script }, context());
    expect(result.frames.map((frame) => frame.headline)).toEqual([
      'Uma landing page apresenta uma oferta ou serviço com um objetivo definido.',
      'A chamada principal precisa deixar claro o que acontece depois do clique.',
      'Com a ação definida, título, descrição e botão passam a trabalhar na mesma direção.',
    ]);
    expect(result.frames.every((frame) => frame.body)).toBe(true);
    expect(result.fallbacks).toContain('headline_split');
    expect(result.fallbacks).not.toContain('headline_too_long');
  });

  it('a screen with an unsupported claim loses its text, never the sequence', () => {
    const result = planCreative(
      { ...storyContent, script: SCRIPT.replace('Tu só confirma o horário.', 'Hoje com 30% de desconto pra ti.') },
      context(),
    );
    expect(result.frames).toHaveLength(3);
    expect(result.frames[1].body).toBeNull();
    expect(result.fallbacks).toContain('body_claim_removed');
  });

  it('fingerprint covers the screens; a legacy single-screen story keeps the old fingerprint', () => {
    const sequence = creativeFingerprint(storyContent);
    const edited = creativeFingerprint({ ...storyContent, script: SCRIPT.replace('correria', 'bagunça') });
    expect(edited).not.toBe(sequence);
    const legacy = { format: 'story', title: 'Pergunta solta?', cta: null, script: 'Pergunta solta? Responde ao story.' };
    expect(creativeFingerprint(legacy)).toBe(creativeFingerprint({ ...legacy, script: null }));
  });

  it('the brief carries the frames and always draws the sequence', () => {
    const result = validateBrief({ ...MODEL_BRIEF, text_overlay: 'none' }, planCreative(storyContent, context()), context());
    expect(result.textOverlay.mode).toBe('headline_cta');
    expect(result.frames).toHaveLength(3);
    expect(result.frames?.[2].cta).toBe('Chama no Direct');
  });

  it('composes one final per screen, each over its own base image', async () => {
    const scenes = ['#334155', '#7c2d12', '#14532d'];
    const generated = await Promise.all(
      scenes.map((background) => sharp({ create: { width: 1008, height: 1792, channels: 3, background } }).jpeg().toBuffer()),
    );
    const result = await composeCreative({
      images: generated,
      brief: validateBrief(MODEL_BRIEF, planCreative(storyContent, context()), context()),
      logo: null,
    });
    expect(result.finals).toHaveLength(3);
    expect(result.previews).toHaveLength(3);
    expect(result.bases).toHaveLength(3);
    for (const final of result.finals) {
      const meta = await sharp(final).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([1008, 1792, 'jpeg']);
    }
    // Different scene and different overlay text per screen.
    expect(result.bases[0].equals(result.bases[1])).toBe(false);
    expect(result.bases[1].equals(result.bases[2])).toBe(false);
    expect(result.finals[0].equals(result.finals[1])).toBe(false);
    expect(result.finals[1].equals(result.finals[2])).toBe(false);
  });
});

describe('single informative story creative', () => {
  const SCRIPT =
    'Agendamento manual consome teu dia inteiro.\nCom agendamento online, o cliente escolhe o horário sozinho e tu só confirma.\nMenos mensagem trocada, menos horário perdido.\nHoje tu agenda como? Responde ao story ou chama no Direct.';
  const storyContent = { format: 'story', title: 'Agendamento manual consome teu dia inteiro.', cta: 'Chama no Direct', script: SCRIPT };

  it('plans one frame from the script: headline + informative body + CTA pill', () => {
    const result = planCreative(storyContent, context());
    expect(result.framesFromScript).toBe(true);
    expect(result.frames).toEqual([
      {
        headline: 'Agendamento manual consome teu dia inteiro.',
        body: 'Com agendamento online, o cliente escolhe o horário sozinho e tu só confirma. Menos mensagem trocada, menos horário perdido. Hoje tu agenda como? Responde ao story ou chama no Direct.',
        cta: 'Chama no Direct',
      },
    ]);
    expect(result.overlay).toEqual(result.frames[0]);
  });

  it('the brief carries the single frame (body included) and always draws it', () => {
    const result = validateBrief({ ...MODEL_BRIEF, text_overlay: 'none' }, planCreative(storyContent, context()), context());
    expect(result.textOverlay.mode).toBe('headline_cta');
    expect(result.frames).toHaveLength(1);
    expect(result.frames?.[0].body).toContain('agendamento online');
  });

  it('fingerprint covers the informative text; editing it marks the creative stale', () => {
    const before = creativeFingerprint(storyContent);
    const edited = creativeFingerprint({ ...storyContent, script: SCRIPT.replace('dia inteiro', 'dia todo') });
    expect(edited).not.toBe(before);
  });

  it('composes one final with headline and body over the base image', async () => {
    const generated = await sharp({ create: { width: 1008, height: 1792, channels: 3, background: '#334155' } }).jpeg().toBuffer();
    const result = await composeCreative({
      images: [generated],
      brief: validateBrief(MODEL_BRIEF, planCreative(storyContent, context()), context()),
      logo: null,
    });
    expect(result.finals).toHaveLength(1);
    expect(result.previews).toHaveLength(1);
    expect(result.bases).toHaveLength(1);
  });
});

describe('recompose after content regeneration (1 screen → 3 screens)', () => {
  const SEQUENCE =
    'Quem agenda pelo WhatsApp conhece essa correria.\n---\nCom agendamento online, o cliente escolhe sozinho.\nTu só confirma o horário.\n---\nHoje tu agenda como? Responde ao story.';
  const current = { format: 'story', title: 'Quem agenda pelo WhatsApp conhece essa correria.', cta: 'Chama no Direct', script: SEQUENCE };

  it('a creative made from the old single screen is stale against the sequence', () => {
    const legacy = { format: 'story', title: 'Qual tarefa tua ferramenta não atende?', cta: null, script: 'Qual tarefa tua ferramenta não atende? Responde ao story.' };
    expect(creativeFingerprint(current)).not.toBe(creativeFingerprint(legacy));
  });

  it('recomposing with the current text produces the 3 frames in publish order', async () => {
    // The old brief: single frame, no frames array (pre-sequence creative).
    const sourceBrief = validateBrief(
      MODEL_BRIEF,
      planCreative({ format: 'story', title: 'Qual tarefa tua ferramenta não atende?', cta: null, script: 'Qual tarefa tua ferramenta não atende? Responde ao story.' }, context()),
      context(),
    );
    expect(sourceBrief.frames).toBeUndefined();

    const brief = recomposedBrief(sourceBrief, planCreative(current, context()), { id: 'old', version: 2 });
    expect(brief.textOverlay.mode).toBe('headline_cta');
    expect(brief.frames?.map((frame) => frame.headline)).toEqual([
      'Quem agenda pelo WhatsApp conhece essa correria.',
      'Com agendamento online, o cliente escolhe sozinho.',
      'Hoje tu agenda como? Responde ao story.',
    ]);
    expect(brief.frames?.[2].cta).toBe('Chama no Direct');
    // The old brief had one shared scene: each screen derives its scene from it.
    expect(brief.frameScenes).toHaveLength(3);
    expect(brief.frameScenes?.[0].subject).toBe(sourceBrief.subject);

    const generated = await sharp({ create: { width: 1008, height: 1792, channels: 3, background: '#334155' } }).jpeg().toBuffer();
    const result = await composeCreative({ images: [generated, generated, generated], brief, logo: null });
    expect(result.finals).toHaveLength(3);
    expect(result.previews).toHaveLength(3);
    expect(result.bases).toHaveLength(3);
  });
});

// -----------------------------------------------------------------------------
// One generated image per story screen (different scene each)
// -----------------------------------------------------------------------------

describe('story sequence: one image per screen', () => {
  const SCRIPT =
    'Quem agenda pelo WhatsApp conhece essa correria.\n---\nCom agendamento online, o cliente escolhe sozinho.\nTu só confirma o horário.\n---\nHoje tu agenda como? Responde ao story.';
  const storyContent = { format: 'story', title: 'Quem agenda pelo WhatsApp conhece essa correria.', cta: 'Chama no Direct', script: SCRIPT };
  const SCENES = [
    { visual_concept: 'A smartphone buzzing with messages on a busy desk.', subject: 'A smartphone beside a paper agenda.', environment: 'Small salon reception, morning rush.', composition: 'Phone in the lower half, calm upper area.' },
    { visual_concept: 'A client calmly picking a time slot.', subject: 'Hands holding a smartphone with blank calendar blocks.', environment: 'Bright, tidy salon interior.', composition: 'Hands centered low, calm upper area.' },
    { visual_concept: 'An inviting empty salon chair waiting.', subject: 'A single salon chair with soft light.', environment: 'Warm minimal salon at golden hour.', composition: 'Chair in the lower third, calm upper area.' },
  ];
  const sequenceBrief = (output: Partial<BriefModelOutput> = {}) =>
    validateBrief({ ...MODEL_BRIEF, frames: SCENES, ...output }, planCreative(storyContent, context()), context());
  const sequenceJob = (): CreativeJob => ({
    ...JOB,
    plan: planCreative(storyContent, context()),
    content: { ...JOB.content, format: 'story', title: storyContent.title, script: SCRIPT, cta: storyContent.cta },
  });
  /** Image provider that answers each call with a distinct image (or fails the given calls). */
  function frameProvider(failCalls: number[] = []): ImageProvider & { calls: ImageRequest[] } {
    const calls: ImageRequest[] = [];
    return {
      id: 'openai',
      calls,
      async generateImage(request) {
        calls.push(request);
        if (failCalls.includes(calls.length)) throw new AIError('provider_error');
        return {
          image: Buffer.from(`image-${calls.length}`),
          mimeType: 'image/jpeg',
          model: request.model,
          usage: { textInputTokens: 100, imageInputTokens: 0, outputTokens: 1000 },
        };
      },
    };
  }
  const echoCompose = vi.fn(async ({ images }: { images: Buffer[] }) => ({
    finals: images.map((image) => Buffer.from(`final-${image.toString()}`)),
    bases: images,
    previews: images.map(() => Buffer.from('preview')),
    width: 1008,
    height: 1792,
    byteSize: 5,
  }));

  it('the brief keeps one sanitized scene per screen; a missing scene falls back to the main scene with a warning', () => {
    const result = sequenceBrief();
    expect(result.frameScenes).toHaveLength(3);
    expect(new Set(result.frameScenes?.map((scene) => scene.subject)).size).toBe(3);
    expect(result.frameScenes?.[1].subject).toContain('blank calendar blocks');

    const missing = sequenceBrief({ frames: [] });
    expect(missing.frameScenes).toHaveLength(3);
    expect(missing.frameScenes?.every((scene) => scene.subject === missing.subject)).toBe(true);
    expect(missing.warnings.join(' ')).toMatch(/frames: esperadas 3 cenas/);

    // A scene sentence that could put text in the image is removed like the main fields.
    const risky = sequenceBrief({
      frames: [{ ...SCENES[0], subject: 'A phone with a big headline on screen. A smartphone beside a paper agenda.' }, SCENES[1], SCENES[2]],
    });
    expect(risky.frameScenes?.[0].subject).toBe('A smartphone beside a paper agenda.');

    // Single-frame briefs carry no scenes, whatever the model returned.
    expect(brief({ frames: SCENES }).frameScenes).toBeUndefined();
  });

  it('each screen gets its own image prompt: different scene, same family, no overlay text', () => {
    const result = sequenceBrief();
    const prompts = [0, 1, 2].map((index) => buildImagePrompt(result, index));
    expect(new Set(prompts).size).toBe(3);
    expect(prompts[0]).toContain('screen 1 of a 3-screen story sequence');
    expect(prompts[0]).toContain('smartphone beside a paper agenda');
    expect(prompts[1]).toContain('blank calendar blocks');
    expect(prompts[2]).toContain('salon chair');
    for (const prompt of prompts) {
      expect(prompt).toContain('same visual family');
      expect(prompt).toContain('#7c3aed');
      for (const rule of IMAGE_PROMPT_RULES) expect(prompt).toContain(rule);
      expect(prompt).not.toContain('Quem agenda');
      expect(prompt).not.toContain('Chama no Direct');
    }
  });

  it('generation asks for 3 images with distinct directions and records the 3-image cost', async () => {
    const provider = frameProvider();
    const { deps: d, store, files } = deps({
      ai: fakeAI({ ...MODEL_BRIEF, frames: SCENES }),
      images: createImageService({ providers: [provider] }),
      compose: echoCompose,
    });
    const result = await runCreativeJob(sequenceJob(), d);

    expect(provider.calls).toHaveLength(3);
    expect(new Set(provider.calls.map((call) => call.prompt)).size).toBe(3);
    // Brief (0.0005) + 3 images (0.0305 each).
    expect(result).toEqual({ status: 'ready', costUsd: 0.092 });
    expect(echoCompose).toHaveBeenCalledWith(
      expect.objectContaining({ images: [Buffer.from('image-1'), Buffer.from('image-2'), Buffer.from('image-3')] }),
    );
    const uploaded = (files.upload.mock.calls[0] as unknown as [unknown, { bases: Buffer[]; finals: Buffer[] }])[1];
    expect(uploaded.bases).toHaveLength(3);
    expect(uploaded.finals).toHaveLength(3);
    const done = (store.complete.mock.calls[0] as unknown as [unknown, { costUsd: number; fallbacks: string[]; brief: CreativeBrief }])[1];
    expect(done.costUsd).toBe(0.092);
    expect(done.fallbacks).toEqual([]);
    expect(done.brief.frameScenes).toHaveLength(3);
  });

  it('one screen failing reuses a sibling image (fallback recorded); all failing fails the version', async () => {
    const provider = frameProvider([2]);
    const compose = vi.fn(async ({ images }: { images: Buffer[] }) => ({
      finals: images,
      bases: images,
      previews: images,
      width: 1008,
      height: 1792,
      byteSize: 5,
    }));
    const { deps: d, store } = deps({
      ai: fakeAI({ ...MODEL_BRIEF, frames: SCENES }),
      images: createImageService({ providers: [provider] }),
      compose,
    });
    const result = await runCreativeJob(sequenceJob(), d);
    expect(result).toEqual({ status: 'ready', costUsd: 0.0615 });
    expect(compose).toHaveBeenCalledWith(
      expect.objectContaining({ images: [Buffer.from('image-1'), Buffer.from('image-1'), Buffer.from('image-3')] }),
    );
    const done = (store.complete.mock.calls[0] as unknown as [unknown, { fallbacks: string[] }])[1];
    expect(done.fallbacks).toContain('frame_image_reused');

    const allFail = deps({
      ai: fakeAI({ ...MODEL_BRIEF, frames: SCENES }),
      images: createImageService({ providers: [frameProvider([1, 2, 3])] }),
      compose: echoCompose,
    });
    expect(await runCreativeJob(sequenceJob(), allFail.deps)).toEqual({ status: 'failed', errorCode: 'image_failed' });
    expect(allFail.files.upload).not.toHaveBeenCalled();
  });

  it('recomposing a sequence generates a new image per screen (no base download), keeping its scenes', async () => {
    const provider = frameProvider();
    const { deps: d, store, files } = deps({ images: createImageService({ providers: [provider] }), compose: echoCompose });
    const sourceBrief = sequenceBrief();
    const result = await runCreativeJob(
      {
        ...sequenceJob(),
        source: {
          id: 'source-id',
          version: 2,
          baseStoragePath: 'org-1/content-1/v2-source-id-base.jpg',
          brief: sourceBrief,
          provider: 'openai',
          model: 'gpt-image-2.5-flare',
          quality: 'medium',
        },
      },
      d,
    );
    expect(result).toEqual({ status: 'ready', costUsd: 0.0915 });
    expect(provider.calls).toHaveLength(3);
    expect(new Set(provider.calls.map((call) => call.prompt)).size).toBe(3);
    expect(files.download).not.toHaveBeenCalled();
    const done = (store.complete.mock.calls[0] as unknown as [unknown, { brief: CreativeBrief; prompt: string | null }])[1];
    expect(done.brief.recomposedFrom).toEqual({ creativeId: 'source-id', version: 2 });
    expect(done.brief.frameScenes).toEqual(sourceBrief.frameScenes);
    expect(done.prompt).toContain('screen 3 of a 3-screen story sequence');
  });

  it('recomposing an old sequence brief (one shared scene) still generates per screen', async () => {
    const provider = frameProvider();
    const { deps: d } = deps({ images: createImageService({ providers: [provider] }), compose: echoCompose });
    // Pre-per-screen brief: frames, but no frameScenes.
    const oldBrief = { ...sequenceBrief(), frameScenes: undefined };
    const result = await runCreativeJob(
      {
        ...sequenceJob(),
        source: { id: 'old', version: 1, baseStoragePath: 'org-1/content-1/v1-old-base.jpg', brief: oldBrief, provider: 'openai', model: 'gpt-image-2.5-flare', quality: 'medium' },
      },
      d,
    );
    expect(result.status).toBe('ready');
    expect(provider.calls).toHaveLength(3);
    expect(provider.calls[0].prompt).toContain('screen 1 of a 3-screen story sequence');
  });
});

// -----------------------------------------------------------------------------
// Frame carousel and in-app confirmation (no window.confirm)
// -----------------------------------------------------------------------------

describe('frame carousel', () => {
  const frames = [1, 2, 3].map((n) => ({ imageUrl: `https://signed.test/f${n}.jpg`, previewUrl: `https://signed.test/f${n}-preview.jpg` }));

  it('renders one large frame with arrows, dots, counter and the screen role label', () => {
    const html = renderToStaticMarkup(createElement(FrameCarousel, { frames, version: 3 }));
    expect(html).toContain('Tela 1 · Contexto');
    expect(html).toContain('1/3');
    expect(html).toContain('aria-label="Tela anterior"');
    expect(html).toContain('aria-label="Próxima tela"');
    expect(html.match(/aria-label="Ir para a tela \d"/g)).toHaveLength(3);
    expect(html).toContain('f1-preview.jpg');
    // Only the current frame is shown, not the three side by side.
    expect(html).not.toContain('f2-preview.jpg');
    expect(html).not.toContain('f3-preview.jpg');
  });

  it('navigation wraps around and swipe needs a real horizontal travel', () => {
    expect(frameIndexAt(0, 1, 3)).toBe(1);
    expect(frameIndexAt(2, 1, 3)).toBe(0);
    expect(frameIndexAt(0, -1, 3)).toBe(2);
    expect(frameIndexAt(1, -1, 3)).toBe(0);
    expect(swipeDirection(-80)).toBe(1);
    expect(swipeDirection(80)).toBe(-1);
    expect(swipeDirection(-10)).toBe(0);
    expect(swipeDirection(0)).toBe(0);
  });
});

describe('in-app confirmation dialog', () => {
  it('renders title, message and Confirmar/Cancelar buttons when open, nothing when closed', () => {
    const open = renderToStaticMarkup(
      createElement(ConfirmDialog, {
        open: true,
        title: 'Excluir este rascunho?',
        message: 'Esta ação não pode ser desfeita.',
        confirmLabel: 'Excluir',
        tone: 'danger' as const,
        onConfirm: () => undefined,
        onCancel: () => undefined,
      }),
    );
    expect(open).toContain('<dialog');
    expect(open).toContain('Excluir este rascunho?');
    expect(open).toContain('Esta ação não pode ser desfeita.');
    expect(open).toContain('>Excluir</button>');
    expect(open).toContain('>Cancelar</button>');

    const closed = renderToStaticMarkup(
      createElement(ConfirmDialog, { open: false, title: 'Excluir?', onConfirm: () => undefined, onCancel: () => undefined }),
    );
    expect(closed).toBe('');
  });

  it('no window.confirm/window.alert is left in the app (automation auto-dismisses them)', () => {
    const files = ['app', 'components', 'lib'].flatMap(sourceFiles);
    for (const path of files) {
      expect(read(path), path).not.toMatch(/window\.(confirm|alert)\s*\(/);
    }
  });
});
