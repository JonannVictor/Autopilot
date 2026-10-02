// The contract every image provider adapter implements. The image service
// (service.ts) only talks to this interface. Separate from the text providers
// (lib/ai/providers): a different API, a different result (bytes, not JSON).

import type { ImageProviderId, ImageQuality, ImageSize, ImageUsage } from './models';

export type ImageRequest = {
  /** Exact model id for this provider. */
  model: string;
  /** Built by code from a validated brief (lib/creative/prompt.ts), never typed by a user. */
  prompt: string;
  size: ImageSize;
  quality: ImageQuality;
  signal?: AbortSignal;
};

export type ImageResult = {
  /** The image file as returned by the provider (decoded from base64). */
  image: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  /** Model that served the image. */
  model: string;
  usage: ImageUsage | null;
};

/**
 * Adapters throw AIError (lib/ai/errors.ts) for provider failures and let a
 * caller abort propagate. The API key lives in a closure: never exposed,
 * logged or returned.
 */
export interface ImageProvider {
  readonly id: ImageProviderId;
  generateImage(request: ImageRequest): Promise<ImageResult>;
}

/** "Complex prompts may take up to 2 minutes" (OpenAI guide): one attempt gets 3. */
export const IMAGE_PROVIDER_TIMEOUT_MS = 180_000;
