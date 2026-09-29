// Errors of the Brand Brain extraction itself (after the AI layer answered).
// Model calls go through the AIService (lib/ai/service.ts): this module never
// depends on a provider or an SDK. Provider-level failures arrive as AIError.

import type { TokenUsage } from '@/lib/ai/generations';

export type ExtractionErrorCode = 'invalid_output';

export class ExtractionError extends Error {
  constructor(
    readonly code: ExtractionErrorCode,
    /** Usage of a call that returned an unusable answer (still billed). */
    readonly usage: TokenUsage | null = null,
    readonly servedModel: string | null = null,
  ) {
    super(`extraction:${code}`);
    this.name = 'ExtractionError';
  }
}
