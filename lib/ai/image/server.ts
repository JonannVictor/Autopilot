// The app's ImageService: image providers from the server environment (API
// keys never leave the server), every call recorded in the log + ai_generations.

import 'server-only';
import { getGenerationRecorder } from '../generations-store';
import { PROVIDER_API_KEY_ENV } from '../providers';
import type { ImageProviderId } from './models';
import { createOpenAIImageProvider } from './providers/openai';
import { createImageService, type ImageService } from './service';
import type { ImageProvider } from './types';

const FACTORIES: Record<ImageProviderId, (apiKey: string) => ImageProvider> = {
  // Same key as the OpenAI text provider.
  openai: (apiKey) => createOpenAIImageProvider({ apiKey }),
};

export function createConfiguredImageProviders(env: Record<string, string | undefined> = process.env): ImageProvider[] {
  return (Object.keys(FACTORIES) as ImageProviderId[]).flatMap((id) => {
    const apiKey = env[PROVIDER_API_KEY_ENV[id]]?.trim();
    return apiKey ? [FACTORIES[id](apiKey)] : [];
  });
}

export function getImageService(env: Record<string, string | undefined> = process.env): ImageService {
  return createImageService({ providers: createConfiguredImageProviders(env), recorder: getGenerationRecorder() });
}
