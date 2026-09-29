// Which providers this environment can call. A provider exists only when its
// API key is set (server-only env, never NEXT_PUBLIC_): without the key the
// router treats it as unavailable. No key is required for the app to start.

import 'server-only';
import type { ProviderId } from '../models';
import { createAnthropicProvider } from './anthropic';
import { createGoogleProvider } from './google';
import { createOpenAIProvider } from './openai';
import type { AIProvider } from './types';

/** Environment variable holding each provider's API key. */
export const PROVIDER_API_KEY_ENV: Record<ProviderId, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
};

const FACTORIES: Record<ProviderId, (apiKey: string) => AIProvider> = {
  anthropic: (apiKey) => createAnthropicProvider({ apiKey }),
  openai: (apiKey) => createOpenAIProvider({ apiKey }),
  google: (apiKey) => createGoogleProvider({ apiKey }),
};

export function createConfiguredProviders(env: Record<string, string | undefined> = process.env): AIProvider[] {
  return (Object.keys(FACTORIES) as ProviderId[]).flatMap((id) => {
    const apiKey = env[PROVIDER_API_KEY_ENV[id]]?.trim();
    return apiKey ? [FACTORIES[id](apiKey)] : [];
  });
}
