// Browser side of POST /api/brand/analysis: sends the form values and reads
// the NDJSON progress stream. No React here.

import { readJsonError, readNdjson } from '@/components/app/ndjson';
import type { AnalysisStage } from '@/lib/brand/analysis-constants';
import type { BrandAnalysisField } from '@/lib/brand/analysis';
import type { BrandSuggestion } from '@/lib/brand/extraction/schema';

export type AnalysisValues = { website: string; instagram: string; notes: string };

export type AnalysisOutcome =
  | { type: 'result'; suggestion: BrandSuggestion }
  | { type: 'invalid'; fieldErrors: Partial<Record<BrandAnalysisField, string>> }
  | { type: 'error'; message: string };

const GENERIC_ERROR = 'Não conseguimos concluir a análise agora.';

export async function runAnalysis(
  values: AnalysisValues,
  { signal, onStage }: { signal: AbortSignal; onStage: (stage: AnalysisStage) => void },
): Promise<AnalysisOutcome> {
  const response = await fetch('/api/brand/analysis', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(values),
    signal,
  });

  if (!(response.headers.get('content-type') ?? '').includes('ndjson')) {
    // Validation/permission errors come as JSON; an HTML page means the session ended.
    const data = await readJsonError<{ message?: string; fieldErrors?: Partial<Record<BrandAnalysisField, string>> }>(response);
    if (!data) return { type: 'error', message: 'Sua sessão expirou. Entre novamente.' };
    if (data.fieldErrors) return { type: 'invalid', fieldErrors: data.fieldErrors };
    return { type: 'error', message: data.message ?? GENERIC_ERROR };
  }

  let outcome: AnalysisOutcome = { type: 'error', message: GENERIC_ERROR };
  await readNdjson<
    | { type: 'stage'; stage: AnalysisStage }
    | { type: 'result'; suggestion: BrandSuggestion }
    | { type: 'error'; message: string }
  >(response.body!, (event) => {
    if (event.type === 'stage') {
      onStage(event.stage);
      return false;
    }
    outcome = event.type === 'result' ? { type: 'result', suggestion: event.suggestion } : { type: 'error', message: event.message };
    return true;
  });
  return outcome;
}
