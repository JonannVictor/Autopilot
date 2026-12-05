// Google image adapter: Gemini API generateContent with an image modality
// (POST /v1beta/models/{model}:generateContent), over fetch, no SDK. Request
// and response follow the Gemini image generation docs (checked 2026-12-05):
// generationConfig.responseModalities ["TEXT", "IMAGE"] and
// imageConfig.aspectRatio; the image comes back as base64 inlineData in
// candidates[0].content.parts, with token usage in `usageMetadata`.
//
// The image is returned as PNG (what Gemini serves). Downstream is fine with
// that: lib/creative/compose.ts re-encodes any format sharp reads into the
// sRGB JPEG the final creative needs, and storage always uploads JPEG.

import 'server-only';
import { AIError } from '../../errors';
import { postJson, type FetchLike } from '../../providers/http';
import type { ImageUsage } from '../models';
import { IMAGE_PROVIDER_TIMEOUT_MS, type ImageProvider, type ImageRequest, type ImageResult } from '../types';

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/** Aspect ratios the Gemini image models accept. */
const SUPPORTED_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'] as const;

/** Supported ratio closest to the requested size (log-ratio distance). */
export function aspectRatioForSize({ width, height }: { width: number; height: number }): (typeof SUPPORTED_ASPECT_RATIOS)[number] {
  const target = Math.log(width / height);
  let best: (typeof SUPPORTED_ASPECT_RATIOS)[number] = SUPPORTED_ASPECT_RATIOS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const ratio of SUPPORTED_ASPECT_RATIOS) {
    const [w, h] = ratio.split(':').map(Number);
    const distance = Math.abs(Math.log(w / h) - target);
    if (distance < bestDistance) {
      best = ratio;
      bestDistance = distance;
    }
  }
  return best;
}

type GeneratePayload = {
  modelVersion?: string;
  candidates?: {
    content?: {
      parts?: { text?: string; inlineData?: { mimeType?: string; data?: string } | null }[];
    } | null;
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } | null;
};

function toUsage(usage: GeneratePayload['usageMetadata']): ImageUsage | null {
  if (!usage) return null;
  return { textInputTokens: usage.promptTokenCount ?? 0, imageInputTokens: 0, outputTokens: usage.candidatesTokenCount ?? 0 };
}

const MIME: Record<string, ImageResult['mimeType']> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

export function createGoogleImageProvider({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl,
}: {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): ImageProvider {
  return {
    id: 'google',
    async generateImage({ model, prompt, size, signal }: ImageRequest): Promise<ImageResult> {
      const payload = (await postJson('google', {
        url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
        // Header, not the ?key= query string: URLs end up in logs.
        headers: { 'x-goog-api-key': apiKey },
        body: {
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: { aspectRatio: aspectRatioForSize(size) },
          },
        },
        signal,
        fetchImpl,
        timeoutMs: IMAGE_PROVIDER_TIMEOUT_MS,
      })) as GeneratePayload;

      const servedModel = payload.modelVersion ?? model;
      const usage = toUsage(payload.usageMetadata);
      const part = (payload.candidates?.[0]?.content?.parts ?? []).find((p) => p.inlineData?.data && p.inlineData.mimeType?.startsWith('image/'));
      const encoded = part?.inlineData?.data;
      if (!encoded) throw new AIError('invalid_output', { servedModel });
      const image = Buffer.from(encoded, 'base64');
      if (image.length === 0) throw new AIError('invalid_output', { servedModel });
      const subtype = part.inlineData?.mimeType?.split('/')[1] ?? 'png';
      return { image, mimeType: MIME[subtype] ?? 'image/png', model: servedModel, usage };
    },
  };
}
