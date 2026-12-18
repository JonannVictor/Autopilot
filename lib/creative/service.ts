// Creative Engine pipeline: one version, from "generating" to "ready" or
// "failed".
//
//   generate:  plan (code) → brief (text model, task "creative_brief", via the
//              AIService/router) → validated brief → image prompt(s) (code) →
//              image(s) (ImageService; a story sequence generates one image
//              per screen, each with its own scene) → logo (real file) →
//              composition → Storage → metadata ("ready").
//   recompose: the brief of an existing version + the content's CURRENT text
//              → composition → Storage → a new version. A single frame reuses
//              the stored base image (no new paid generation); a story
//              sequence generates a new image per screen, so its screens
//              never share one scene.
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
  compose(input: { images: Buffer[]; brief: CreativeBrief; logo: Buffer | null }): Promise<ComposedCreative>;
  now?: () => number;
  /** Overrides the deadline (tests). */
  signal?: AbortSignal;
};

export type CreativeJobResult = { status: 'ready'; costUsd: number | null } | { status: 'failed'; errorCode: CreativeErrorCode };

type Stage = 'brief' | 'image' | 'compose' | 'storage';

/** The brief of a recomposition: same visual decisions, the content's current text and the Brand Brain's current logo. */
export function recomposedBrief(source: CreativeBrief, plan: CreativePlan, from: { id: string; version: number }): CreativeBrief {
  let mode = source.textOverlay.mode;
  if (plan.framesFromScript) mode = plan.frames[plan.frames.length - 1].cta ? 'headline_cta' : 'headline';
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
    frames: plan.framesFromScript && mode !== 'none' ? plan.frames : undefined,
    // A sequence recomposes with one generated image per screen: keep the
    // source scenes when they match the current screens; an older brief
    // (one shared scene) derives each screen's scene from its main scene.
    frameScenes:
      plan.frames.length > 1
        ? source.frameScenes?.length === plan.frames.length
          ? source.frameScenes
          : plan.frames.map(() => ({
              visualConcept: source.visualConcept,
              subject: source.subject,
              environment: source.environment,
              composition: source.composition,
            }))
        : undefined,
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
    let images: Buffer[];
    let origin: { provider: string; model: string; quality: CompletedCreative['quality'] };

    // One generated image per frame: a story sequence gets a different scene
    // per screen (brief.frameScenes), everything else a single image. A
    // screen whose generation fails reuses the first image that succeeded
    // (fallback recorded) instead of sinking the whole version; only when
    // every screen fails does the job fail, with the first error.
    const generateImages = async (frameBrief: CreativeBrief): Promise<{ images: Buffer[]; origin: typeof origin; prompts: string[] }> => {
      const frameCount = Math.max(1, plan.frames.length);
      const prompts = Array.from({ length: frameCount }, (_, index) =>
        buildImagePrompt(frameBrief, frameCount > 1 ? index : undefined),
      );
      // Recorded before generating: a failed version keeps what was asked.
      prompt = prompts.join('\n\n');
      log('image', { quality: job.quality, frames: frameCount });
      const results = await Promise.allSettled(
        prompts.map((framePrompt, index) =>
          deps.images.generate({
            purpose: job.quality,
            prompt: framePrompt,
            size: { width: plan.width, height: plan.height },
            context: {
              organizationId: creative.organizationId,
              userId: job.userId,
              feature: 'creative_generation',
              metadata: {
                content_id: creative.contentId,
                creative_id: creative.id,
                version: creative.version,
                ...(frameCount > 1 ? { frame: index + 1, frames: frameCount } : {}),
              },
            },
            signal,
          }),
        ),
      );
      const generated = results.map((result) => (result.status === 'fulfilled' ? result.value : null));
      const first = generated.find((value) => value !== null);
      if (!first) {
        const failure = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
        throw failure.reason;
      }
      for (const value of generated) if (value) addCost(value.costUsd);
      if (generated.some((value) => value === null)) fallbacks.push('frame_image_reused');
      return {
        images: generated.map((value) => (value ?? first).image),
        origin: { provider: first.provider, model: first.model, quality: first.quality },
        prompts,
      };
    };

    if (job.source && plan.frames.length <= 1) {
      // Recompose of a single frame: no model call, reuse the base image.
      const { source } = job;
      if (!source.baseStoragePath || !source.brief || !source.provider || !source.model) throw new CreativeError('not_recomposable');
      brief = recomposedBrief(source.brief, plan, source);
      stage = 'storage';
      images = [await deps.files.download(source.baseStoragePath)];
      origin = { provider: source.provider, model: source.model, quality: source.quality ?? 'medium' };
      addCost(0);
    } else if (job.source) {
      // Recompose of a story sequence: same brief directions and current
      // text, but a new generated image per screen (never one shared scene).
      const { source } = job;
      if (!source.brief) throw new CreativeError('not_recomposable');
      brief = recomposedBrief(source.brief, plan, source);
      stage = 'image';
      const generated = await generateImages(brief);
      images = generated.images;
      origin = generated.origin;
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

      stage = 'image';
      const generated = await generateImages(brief);
      images = generated.images;
      origin = generated.origin;
    }

    stage = 'compose';
    const logo = await logoPromise;
    if (logo && !logo.ok) fallbacks.push(logo.fallback);
    if (!logo?.ok) brief = { ...brief, logoUsage: 'none' };
    signal.throwIfAborted();
    const composed = await deps.compose({ images, brief, logo: logo?.ok ? logo.image : null });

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
