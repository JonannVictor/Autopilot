// ImageService: the only entry point features use to generate an image. A
// feature asks for a purpose ("standard" for everyday generation, "high" for a
// higher-quality version) and the service picks the model from the image
// catalog, calls the provider, measures the call and records it in the same
// ai_generations infrastructure as the text models (task "image_generation").
//
// One attempt per request, no fallback to another model: an image costs
// cents, a silent retry on a pricier model would hide that cost. The caller
// (the Creative Engine) shows the failure and the user decides to try again.

import { AIError } from '../errors';
import { logGenerationRecorder, safeRecord, type GenerationRecorder } from '../generations';
import type { GenerationContext } from '../service';
import {
  DEFAULT_IMAGE_PROVIDER_ORDER,
  estimateImageCostUsd,
  IMAGE_MODEL_CATALOG,
  imageSizeError,
  type ImageModelSpec,
  type ImageProviderId,
  type ImagePurpose,
  type ImageQuality,
  type ImageSize,
  type ImageUsage,
} from './models';
import type { ImageProvider, ImageResult } from './types';

/** Task recorded in ai_generations for every image call. */
export const IMAGE_TASK = 'image_generation';

export type ImageGenerationRequest = {
  purpose: ImagePurpose;
  prompt: string;
  size: ImageSize;
  context: GenerationContext;
  signal?: AbortSignal;
};

export type ImageGeneration = Pick<ImageResult, 'image' | 'mimeType'> & {
  provider: ImageProvider['id'];
  model: string;
  quality: ImageQuality;
  usage: ImageUsage | null;
  costUsd: number | null;
  durationMs: number;
};

export interface ImageService {
  /** Model that would serve the purpose now (null: no image provider configured). */
  plan(purpose: ImagePurpose): ImageModelSpec | null;
  generate(request: ImageGenerationRequest): Promise<ImageGeneration>;
}

export type ImageServiceOptions = {
  providers: readonly ImageProvider[];
  recorder?: GenerationRecorder;
  /**
   * Provider preference order (default: OpenAI first). The catalog is ranked
   * by this order, so the first configured provider that serves a purpose
   * wins. OpenAI stays the default because the Gemini image models have no
   * free tier: a Google key without billing must never be picked ahead of
   * the provider that has credit. Pass ['google', 'openai'] to prefer
   * Gemini once its key has billing enabled. Unknown ids are ignored;
   * duplicates are removed. Set it with IMAGE_PROVIDER_ORDER=google,openai.
   */
  providerOrder?: readonly ImageProviderId[];
  catalog?: readonly ImageModelSpec[];
  now?: () => number;
};

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (error instanceof Error && error.name === 'AbortError');
}

export function createImageService({
  providers,
  providerOrder = DEFAULT_IMAGE_PROVIDER_ORDER,
  recorder = logGenerationRecorder,
  catalog = IMAGE_MODEL_CATALOG,
  now = () => Date.now(),
}: ImageServiceOptions): ImageService {
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
    const rank = new Map(providerOrder.map((id, index) => [id, index]));
  const orderedCatalog = [...catalog].sort((a, b) => (rank.get(a.provider) ?? providerOrder.length) - (rank.get(b.provider) ?? providerOrder.length));
  const plan = (purpose: ImagePurpose) => orderedCatalog.find((model) => model.purpose === purpose && byId.has(model.provider)) ?? null;

    return {
    plan,

    async generate({ purpose, prompt, size, context, signal }: ImageGenerationRequest): Promise<ImageGeneration> {
      const spec = plan(purpose);
      if (!spec) throw new AIError('no_provider_available');
      const sizeError = imageSizeError(size);
      if (sizeError) throw new Error(`Invalid image size ${size.width}x${size.height}: ${sizeError}`);

      const provider = byId.get(spec.provider)!;
      const started = now();
      let servedModel = spec.id;
      let usage: ImageUsage | null = null;
      let errorCode: string | null = null;
      try {
        const result = await provider.generateImage({ model: spec.id, prompt, size, quality: spec.quality, signal });
        servedModel = result.model;
        usage = result.usage;
        const durationMs = Math.max(0, now() - started);
        console.info('[ai:image] served', JSON.stringify({ provider: spec.provider, model: servedModel, size: `${size.width}x${size.height}`, durationMs }));
        return {
          image: result.image,
          mimeType: result.mimeType,
          provider: spec.provider,
          model: servedModel,
          quality: spec.quality,
          usage,
          costUsd: estimateImageCostUsd(servedModel, usage),
          durationMs,
        };
      } catch (error) {
        errorCode = error instanceof AIError ? error.code : isAbort(error, signal) ? 'aborted' : 'unexpected';
        throw error;
      } finally {
        await safeRecord(recorder, {
          feature: context.feature ?? IMAGE_TASK,
          task: IMAGE_TASK,
          organizationId: context.organizationId,
          userId: context.userId ?? null,
          provider: spec.provider,
          model: servedModel,
          requestedModel: spec.id,
          // ai_generations keeps total input/output tokens; the text/image split goes in metadata.
          usage: usage ? { inputTokens: usage.textInputTokens + usage.imageInputTokens, outputTokens: usage.outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 } : null,
          costUsd: estimateImageCostUsd(servedModel, usage),
          durationMs: Math.max(0, now() - started),
          status: errorCode ? 'error' : 'success',
          errorCode,
          metadata: {
            ...context.metadata,
            purpose,
            quality: spec.quality,
            size: `${size.width}x${size.height}`,
            text_input_tokens: usage?.textInputTokens ?? 0,
            image_input_tokens: usage?.imageInputTokens ?? 0,
          },
        });
      }
    },
  };
}
