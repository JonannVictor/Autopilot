// Image model catalog: which image models the Creative Engine may use and
// what they cost. Plain data, no SDK and no secrets: safe anywhere. Kept apart
// from the text catalog (lib/ai/models.ts): image models are priced and routed
// differently and never serve a text task.
//
// Sources (checked 2026-10-02 for OpenAI, 2026-12-05 for Google — review when
// adding or changing a model):
//  - ids and endpoints: OpenAI image generation guide
//    (developers.openai.com/api/docs/guides/image-generation) and the model
//    page of gpt-image-2.5-flare (default snapshot gpt-image-2.5-flare-2026-09-08);
//  - prices: OpenAI pricing page, identical for both models — text input $5,
//    image input $8, image output $30 per million tokens (standard tier);
//  - Google image models: Gemini image generation guide
//    (ai.google.dev/gemini-api/docs/image-generation). The endpoint is
//    generativelanguage.googleapis.com/v1beta/models/{model}:generateContent.
//    gemini-2.5-flash-image is the standard model and gemini-3-pro-image the
//    high-quality one. NOTE: the Gemini image models have no free tier, so a
//    Google key without billing must never be picked ahead of OpenAI. Opt in
//    with IMAGE_PROVIDER_ORDER=google,openai once Google has billing.
//  - prices: Google pricing page. flash-image $0.30 text input, $0.30 image
//    input, $30 image output per million tokens; pro-image $2 text input, $2
//    image input, $120 image output per million tokens.
//  - sizes: same WIDTHxHEIGHT rules as OpenAI: both edges multiples of 16,
//    aspect ratio between 1:3 and 3:1, no edge above 3840 px, 655,360 to
//    8,294,400 pixels in total. The provider requests the closest supported
//    aspect ratio (1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9).
//  - sizes: WIDTHxHEIGHT, both edges multiples of 16, aspect ratio between 1:3
//    and 3:1, no edge above 3840 px, 655,360 to 8,294,400 pixels in total.

export const IMAGE_PROVIDERS = ['google', 'openai'] as const;
export type ImageProviderId = (typeof IMAGE_PROVIDERS)[number];
export const DEFAULT_IMAGE_PROVIDER_ORDER = ['openai', 'google'] as const;

export function parseImageProviderOrder(value: string | undefined): readonly ImageProviderId[] {
  if (!value) return DEFAULT_IMAGE_PROVIDER_ORDER;
  const order = value
    .split(',')
  .map((id) => id.trim().toLowerCase())
  .filter((id): id is ImageProviderId => (IMAGE_PROVIDERS as readonly string[]).includes(id));
return [...new Set(order)];
}

/** What the image is for: everyday generation (speed) or a higher-quality final version. */
export const IMAGE_PURPOSES = ['standard', 'high'] as const;
export type ImagePurpose = (typeof IMAGE_PURPOSES)[number];

/** Quality values of the Images API. */
export type ImageQuality = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'auto';

/** USD per million tokens. */
export type ImagePrice = { textInput: number; imageInput: number; output: number };

export type ImageModelSpec = {
  provider: ImageProviderId;
  /** Exact id sent to the provider API. */
  id: string;
  purpose: ImagePurpose;
  quality: ImageQuality;
  price: ImagePrice;
};

const GPT_IMAGE_2_5_PRICE: ImagePrice = { textInput: 5, imageInput: 8, output: 30 };
const GEMINI_FLASH_IMAGE_PRICE: ImagePrice = { textInput: 0.3, imageInput: 0.3, output: 30 };
const GEMINI_PRO_IMAGE_PRICE: ImagePrice = { textInput: 2, imageInput: 2, output: 120 };

export const IMAGE_MODEL_CATALOG: readonly ImageModelSpec[] = [
  // "Fast, high-quality everyday image generation."
  { provider: 'openai', id: 'gpt-image-2.5-flare', purpose: 'standard', quality: 'medium', price: GPT_IMAGE_2_5_PRICE },
  // "Workflows where editing precision matters most": final/regeneration in high quality.
  { provider: 'openai', id: 'gpt-image-2.5-sunburst', purpose: 'high', quality: 'high', price: GPT_IMAGE_2_5_PRICE },
  // Gemini image models: flash-image is the standard model, pro-image the high-quality one.
  { provider: 'google', id: 'gemini-2.5-flash-image', purpose: 'standard', quality: 'medium', price: GEMINI_FLASH_IMAGE_PRICE },
  { provider: 'google', id: 'gemini-3-pro-image', purpose: 'high', quality: 'high', price: GEMINI_PRO_IMAGE_PRICE },
];

/** Catalog entry for a model id; served ids may carry a snapshot suffix (e.g. "-2026-09-08"). */
export function findImageModel(id: string, catalog: readonly ImageModelSpec[] = IMAGE_MODEL_CATALOG): ImageModelSpec | undefined {
  return catalog.find((model) => model.id === id) ?? catalog.find((model) => id.startsWith(`${model.id}-2`));
}

export type ImageSize = { width: number; height: number };

export const IMAGE_SIZE_LIMITS = { multiple: 16, maxEdge: 3840, minPixels: 655_360, maxPixels: 8_294_400, maxRatio: 3 } as const;

/** Why a size is not accepted by the Images API, or null when it is. */
export function imageSizeError({ width, height }: ImageSize): string | null {
  const L = IMAGE_SIZE_LIMITS;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return 'invalid dimensions';
  if (width % L.multiple !== 0 || height % L.multiple !== 0) return `edges must be multiples of ${L.multiple}`;
  if (width > L.maxEdge || height > L.maxEdge) return `edges must be at most ${L.maxEdge}px`;
  if (Math.max(width, height) / Math.min(width, height) > L.maxRatio) return 'aspect ratio must be between 1:3 and 3:1';
  const pixels = width * height;
  if (pixels < L.minPixels || pixels > L.maxPixels) return `total pixels must be between ${L.minPixels} and ${L.maxPixels}`;
  return null;
}

/** Tokens of one image call, as the Images API reports them. */
export type ImageUsage = { textInputTokens: number; imageInputTokens: number; outputTokens: number };

/**
 * USD cost from the catalog prices. Every output token is priced as image
 * output (the only output rate published for these models). Null for an
 * unknown model or a call without usage.
 */
export function estimateImageCostUsd(model: string, usage: ImageUsage | null): number | null {
  const price = findImageModel(model)?.price;
  if (!price || !usage) return null;
  const perToken = (usd: number) => usd / 1_000_000;
  const cost =
    usage.textInputTokens * perToken(price.textInput) + usage.imageInputTokens * perToken(price.imageInput) + usage.outputTokens * perToken(price.output);
  return Math.round(cost * 1_000_000) / 1_000_000;
}
