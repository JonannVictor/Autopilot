// The model behind the Brand Brain extraction, as an interface: the service
// depends on this, not on a provider SDK, so tests use a fake model and the
// provider can change without touching the extraction logic.

import type { TokenUsage } from '@/lib/ai/generations';

export type ExtractionRequest = { system: string; user: string; signal?: AbortSignal };

export type ExtractionModelResult = {
  /** Parsed JSON as returned by the model. Unvalidated: the service validates it. */
  output: unknown;
  /** Model that actually served the response. */
  model: string;
  usage: TokenUsage | null;
};

export interface BrandExtractionModel {
  readonly provider: string;
  /** Requested model id. */
  readonly model: string;
  extract(request: ExtractionRequest): Promise<ExtractionModelResult>;
}

export type ExtractionErrorCode =
  | 'not_configured'
  | 'rate_limited'
  | 'provider_error'
  | 'refused'
  | 'truncated'
  | 'invalid_output';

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
