// Browser side of POST /api/strategy/generate: reads the NDJSON progress
// stream. No React here.

import { readJsonError, readNdjson } from '@/components/app/ndjson';
import type { StrategyStage } from '@/lib/strategy/constants';

export type GenerationOutcome =
  | { type: 'result'; strategyId: string; version: number }
  | { type: 'error'; message: string; incompleteBrand?: boolean };

const GENERIC_ERROR = 'Não conseguimos gerar a estratégia agora.';

type ErrorBody = { message?: string; code?: string };

export async function runStrategyGeneration({
  signal,
  onStage,
}: {
  signal: AbortSignal;
  onStage: (stage: StrategyStage) => void;
}): Promise<GenerationOutcome> {
  const response = await fetch('/api/strategy/generate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal,
  });

  if (!(response.headers.get('content-type') ?? '').includes('ndjson')) {
    // Permission/readiness errors come as JSON; an HTML page means the session ended.
    const data = await readJsonError<ErrorBody>(response);
    if (!data) return { type: 'error', message: 'Sua sessão expirou. Entre novamente.' };
    return { type: 'error', message: data.message ?? GENERIC_ERROR, incompleteBrand: data.code === 'incomplete_brand' };
  }

  let outcome: GenerationOutcome = { type: 'error', message: GENERIC_ERROR };
  await readNdjson<
    | { type: 'stage'; stage: StrategyStage }
    | { type: 'result'; strategyId: string; version: number }
    | { type: 'error'; message: string }
  >(response.body!, (event) => {
    if (event.type === 'stage') {
      onStage(event.stage);
      return false;
    }
    outcome =
      event.type === 'result'
        ? { type: 'result', strategyId: event.strategyId, version: event.version }
        : { type: 'error', message: event.message };
    return true;
  });
  return outcome;
}
