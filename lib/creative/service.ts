// Creative Engine pipeline: one version, from "generating" to "ready" or
// "failed".
//
//   generate:  plan (code) → brief (text model, task "creative_brief", via the
//              AIService/router) → validated brief → image prompt (code) →
//              image (ImageService) → logo (real file) → composition → Storage
//              → metadata ("ready").
//   recompose: the base image and brief of an existing version + the content's
//              CURRENT text → composition → Storage → a new version, without
//              a new (paid) image generation.
//
// Every dependency is injected (server.ts wires the real ones; tests use
// fakes). Runs in the background after the request answered (route uses
// after()), so it never uses the request's signal: it has its own deadline.

import type { AIService } from '@/lib/ai/service';
import type { BrandContext } from '@/lib/ai/types';
import type { ImageService } from '@/lib/ai/image/service';
import type { ComposedCreative } from './compose';
import { creativeErrorCode, CreativeError, type CreativeErrorCode } from './errors';
import type { LogoResult } from './logo';
import { BRIEF_SYSTEM_PROMPT, buildBriefUserMessage, buildImagePrompt, type BriefContent } from './prompt';
import type { CompletedCreative } from './repository';
import { briefModelOutputSchema } from './schema';
import { creativeFilePaths, creativePaths, type CreativeFiles, type CreativePaths } from './storage';
import { BRIEF_VERSION, type Creative, type CreativeBrief, type CreativePlan, type CreativeQuality } from './types';
import { validateBrief } from './validation';

/** The brief is a short structured answer: standard task, little reasoning. */
export const BRIEF_ROUTE = { task: 'creative_brief', complexity: 'standard' } as const;
const BRIEF_MAX_OUTPUT_TOKENS = 4_000;

/** Whole-pipeline deadline: below the route's maxDuration (300 s), so a failure is recorded before the function stops. */
export const CREATIVE_DEADLINE_MS = 270_000;

export type CreativeJob = {
  creative: Pick<Creative, 'id' | 'organizationId' | 'contentId' | 'version'>;
  plan: CreativePlan;
  context: BrandContext;
  content: BriefContent;
  quality: CreativeQuality;
  userId: string | null;
  /** Recompose: the version whose base image and brief are reused. */
  source?: Pick<Creative, 'id' | 'version' | 'baseStoragePath' | 'brief' | 'provider' | 'model' | 'quality'> | null;
};

export type CreativeDeps = {
  ai: AIService;
  images: ImageService;
  store: {
    complete(creative: Pick<Creative, 'id' | 'contentId'>, done: CompletedCreative): Promise<unknown>;
    fail(creativeId: string, failure: { errorCode: string; costUsd: number | null; durationMs: number; prompt: string | null; brief: CreativeBrief | null; fallbacks: string[] }): Promise<void>;
  };
  files: {
    upload(paths: CreativePaths, files: CreativeFiles): Promise<void>;
    download(path: string): Promise<Buffer>;
    remove(paths: string[]): Promise<void>;
  };
  loadLogo(url: string, signal: AbortSignal): Promise<LogoResult>;
  compose(input: { image: Buffer; brief: CreativeBrief; logo: Buffer | null }): Promise<ComposedCreative>;
  now?: () => number;
  /** Overrides the deadline (tests). */
  signal?: AbortSignal;
};

export type CreativeJobResult = { status: 'ready'; costUsd: number | null } | { status: 'failed'; errorCode: CreativeErrorCode };

type Stage = 'brief' | 'image' | 'compose' | 'storage';

/** The brief of a recomposition: same visual decisions, the content's current text and the Brand Brain's current logo. */
export function recomposedBrief(source: CreativeBrief, plan: CreativePlan, from: { id: string; version: number }): CreativeBrief {
  let mode = source.textOverlay.mode;
  if (plan.frames.length > 1) mode = plan.frames[plan.frames.length - 1].cta ? 'headline_cta' : 'headline';
  else if (!plan.overlay.headline) mode = 'none';
  else if (mode === 'none') mode = 'headline';
  else if (mode === 'headline_cta' && !plan.overlay.cta) mode = 'headline';
  return {
    ...source,
    textOverlay: {
      ...source.textOverlay,
      mode,
      headline: mode === 'none' ? null : plan.overlay.headline,
      cta: mode === 'headline_cta' ? plan.frames[plan.frames.length - 1].cta : null,
    },
    frames: plan.frames.length > 1 && mode !== 'none' ? plan.frames : undefined,
    logoUsage: plan.logoUrl ? 'corner' : 'none',
    logoSource: plan.logoUrl,
    warnings: [],
    recomposedFrom: { creativeId: from.id, version: from.version },
  };
}

export async function runCreativeJob(job: CreativeJob, deps: CreativeDeps): Promise<CreativeJobResult> {
  const now = deps.now ?? (() => Date.now());
  const started = now();
  const signal = deps.signal ?? AbortSignal.timeout(CREATIVE_DEADLINE_MS);
  const { creative, plan, context } = job;
  const fallbacks = [...plan.fallbacks];
  const paths = creativePaths({ organizationId: creative.organizationId, contentId: creative.contentId, version: creative.version, id: creative.id });
  const log = (event: string, extra: object = {}) =>
    console.info(`[creative] ${event}`, JSON.stringify({ creative: creative.id, version: creative.version, ...extra }));

  let stage: Stage = 'brief';
  let brief: CreativeBrief | null = null;
  let prompt: string | null = null;
  let costUsd: number | null = null;
  let uploaded = false;
  const addCost = (value: number | null) => {
    if (value !== null) costUsd = Math.round(((costUsd ?? 0) + value) * 1_000_000) / 1_000_000;
  };

  // The logo is fetched while the models work; a problem only becomes a fallback.
  const logoPromise: Promise<LogoResult | null> = plan.logoUrl
    ? deps.loadLogo(plan.logoUrl, signal).catch((): LogoResult => ({ ok: false, fallback: 'logo_unavailable' }))
    : Promise.resolve(null);

  try {
    let image: Buffer;
    let origin: { provider: string; model: string; quality: CompletedCreative['quality'] };

    if (job.source) {
      // Recompose: no model call.
      const { source } = job;
      if (!source.baseStoragePath || !source.brief || !source.provider || !source.model) throw new CreativeError('not_recomposable');
      brief = recomposedBrief(source.brief, plan, source);
      stage = 'storage';
      image = await deps.files.download(source.baseStoragePath);
      origin = { provider: source.provider, model: source.model, quality: source.quality ?? 'medium' };
      addCost(0);
    } else {
      log('brief');
      const answer = await deps.ai.generateStructured({
        ...BRIEF_ROUTE,
        schema: briefModelOutputSchema,
        system: BRIEF_SYSTEM_PROMPT,
        prompt: buildBriefUserMessage({ context, content: job.content, plan }),
        context: {
          organizationId: creative.organizationId,
          userId: job.userId,
          feature: 'creative_brief',
          metadata: { content_id: creative.contentId, creative_id: creative.id },
        },
        maxOutputTokens: BRIEF_MAX_OUTPUT_TOKENS,
        effort: 'low',
        signal,
      });
      addCost(answer.costUsd);
      brief = validateBrief(answer.output, plan, context, { writtenBy: { provider: answer.provider, model: answer.model } });
      prompt = buildImagePrompt(brief);

      stage = 'image';
      log('image', { quality: job.quality });
      const generated = await deps.images.generate({
        purpose: job.quality,
        prompt,
        size: { width: plan.width, height: plan.height },
        context: {
          organizationId: creative.organizationId,
          userId: job.userId,
          feature: 'creative_generation',
          metadata: { content_id: creative.contentId, creative_id: creative.id, version: creative.version },
        },
        signal,
      });
      addCost(generated.costUsd);
      image = generated.image;
      origin = { provider: generated.provider, model: generated.model, quality: generated.quality };
    }

    stage = 'compose';
    const logo = await logoPromise;
    if (logo && !logo.ok) fallbacks.push(logo.fallback);
    if (!logo?.ok) brief = { ...brief, logoUsage: 'none' };
    signal.throwIfAborted();
    const composed = await deps.compose({ image, brief, logo: logo?.ok ? logo.image : null });

    stage = 'storage';
    signal.throwIfAborted();
    await deps.files.upload(paths, composed);
    uploaded = true;
    await deps.store.complete(creative, {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: composed.width,
      height: composed.height,
      byteSize: composed.byteSize,
      ...origin,
      prompt,
      brief,
      briefVersion: BRIEF_VERSION,
      costUsd,
      durationMs: now() - started,
      fallbacks: [...new Set(fallbacks)],
      sourceFingerprint: plan.fingerprint,
    });
    log('ready', { durationMs: now() - started, costUsd });
    return { status: 'ready', costUsd };
  } catch (error) {
    const errorCode = signal.aborted && !(error instanceof CreativeError) ? 'timeout' : creativeErrorCode(error, stage);
    if (errorCode === 'unexpected' || errorCode.endsWith('_failed')) console.error(`[creative] ${stage} failed`, error);
    log('failed', { stage, errorCode });
    if (uploaded) await deps.files.remove(creativeFilePaths(paths, plan.frames.length)).catch(() => undefined);
    try {
      await deps.store.fail(creative.id, { errorCode, costUsd, durationMs: now() - started, prompt, brief, fallbacks: [...new Set(fallbacks)] });
    } catch (failError) {
      // The version stays "generating" until it is expired as stale (GENERATION_STALE_MS).
      console.error('[creative] could not record the failure', failError);
    }
    return { status: 'failed', errorCode };
  }
}
