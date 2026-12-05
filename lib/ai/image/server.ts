// The app's ImageService: image providers from the server environment (API
// keys never leave the server), every call recorded in the log + ai_generations.

import 'server-only';
import { getGenerationRecorder } from '../generations-store';
import { PROVIDER_API_KEY_ENV } from '../providers';
import { parseImageProviderOrder, type ImageProviderId } from './models';
import { createOpenAIImageProvider } from './providers/openai';
import { createGoogleImageProvider } from './providers/google';
import { createImageService, type ImageService } from './service';
import type { ImageProvider } from './types';

const FACTORIES: Record<ImageProviderId, (apiKey: string) => ImageProvider> = {
  // Same keys as the text providers; the catalog prefers Gemini when its key is set.
  google: (apiKey) => createGoogleImageProvider({ apiKey }),
  openai: (apiKey) => createOpenAIImageProvider({ apiKey }),
};

export function createConfiguredImageProviders(env: Record<string, string | undefined> = process.env): ImageProvider[] {
  return (Object.keys(FACTORIES) as ImageProviderId[]).flatMap((id) => {
    const apiKey = env[PROVIDER_API_KEY_ENV[id]]?.trim();
    return apiKey ? [FACTORIES[id](apiKey)] : [];
  });
}

export function getImageService(env: Record<string, string | undefined> = process.env): ImageService {
  return createImageService({
    providers: createConfiguredImageProviders(env),
    recorder: getGenerationRecorder(),
    // Optional: "google,openai" — prefer Gemini once its key has billing
    // enabled (its image models have no free tier). Default: OpenAI first.
    providerOrder: parseImageProviderOrder(env.IMAGE_PROVIDER_ORDER),
  });
}
