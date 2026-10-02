// OpenAI image adapter: Images API (POST /v1/images/generations) over fetch,
// no SDK. Request and response follow the official guide and API reference
// (checked 2026-10-02): JSON body with model, prompt, size "WxH", quality,
// output_format, output_compression and n; the answer carries the image as
// base64 in data[0].b64_json and the token usage in `usage`.

import 'server-only';
import { AIError } from '../../errors';
import { postJson, type FetchLike } from '../../providers/http';
import type { ImageUsage } from '../models';
import { IMAGE_PROVIDER_TIMEOUT_MS, type ImageProvider, type ImageRequest, type ImageResult } from '../types';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

type ImagesPayload = {
  data?: { b64_json?: string | null }[];
  output_format?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { text_tokens?: number; image_tokens?: number } | null;
  } | null;
};

function toUsage(usage: ImagesPayload['usage']): ImageUsage | null {
  if (!usage) return null;
  const input = usage.input_tokens ?? 0;
  const image = usage.input_tokens_details?.image_tokens ?? 0;
  const text = usage.input_tokens_details?.text_tokens ?? Math.max(0, input - image);
  return { textInputTokens: text, imageInputTokens: image, outputTokens: usage.output_tokens ?? 0 };
}

const MIME: Record<string, ImageResult['mimeType']> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export function createOpenAIImageProvider({
  apiKey,
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl,
}: {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): ImageProvider {
  return {
    id: 'openai',
    async generateImage({ model, prompt, size, quality, signal }: ImageRequest): Promise<ImageResult> {
      const payload = (await postJson('openai', {
        url: `${baseUrl}/images/generations`,
        headers: { authorization: `Bearer ${apiKey}` },
        body: {
          model,
          prompt,
          size: `${size.width}x${size.height}`,
          quality,
          // JPEG straight away: the final creative is a JPEG (Instagram accepts only JPEG).
          output_format: 'jpeg',
          output_compression: 95,
          n: 1,
        },
        signal,
        fetchImpl,
        timeoutMs: IMAGE_PROVIDER_TIMEOUT_MS,
      })) as ImagesPayload;

      const usage = toUsage(payload.usage);
      const encoded = payload.data?.[0]?.b64_json;
      if (!encoded) throw new AIError('invalid_output', { servedModel: model });
      const image = Buffer.from(encoded, 'base64');
      if (image.length === 0) throw new AIError('invalid_output', { servedModel: model });
      return { image, mimeType: MIME[payload.output_format ?? 'jpeg'] ?? 'image/jpeg', model, usage };
    },
  };
}
