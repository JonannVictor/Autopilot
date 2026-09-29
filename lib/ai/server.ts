// The app's AIService: providers from the server environment (API keys never
// leave the server), generations recorded in the log + ai_generations.

import 'server-only';
import { getGenerationRecorder } from './generations-store';
import { createConfiguredProviders } from './providers';
import { parseProviderOrder } from './router';
import { createAIService, type AIService } from './service';

export function getAIService(env: Record<string, string | undefined> = process.env): AIService {
  return createAIService({
    providers: createConfiguredProviders(env),
    recorder: getGenerationRecorder(),
    // Optional: "anthropic,openai,google" — global preference when a task has none.
    providerOrder: parseProviderOrder(env.AI_PROVIDER_ORDER),
    // Optional: pin the Brand Brain model (must be in lib/ai/models.ts).
    pins: { brand_analysis: env.BRAND_ANALYSIS_MODEL?.trim() || undefined },
  });
}
