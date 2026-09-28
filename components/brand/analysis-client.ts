// Browser side of POST /api/brand/analysis: sends the form values and reads
// the NDJSON progress stream. No React here.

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

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('ndjson')) {
    // Validation/permission errors come as JSON; an HTML page means the session ended.
    if (!contentType.includes('json')) return { type: 'error', message: 'Sua sessão expirou. Entre novamente.' };
    const data = (await response.json().catch(() => null)) as {
      message?: string;
      fieldErrors?: Partial<Record<BrandAnalysisField, string>>;
    } | null;
    if (data?.fieldErrors) return { type: 'invalid', fieldErrors: data.fieldErrors };
    return { type: 'error', message: data?.message ?? GENERIC_ERROR };
  }

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const event = JSON.parse(line) as
        | { type: 'stage'; stage: AnalysisStage }
        | { type: 'result'; suggestion: BrandSuggestion }
        | { type: 'error'; message: string };
      if (event.type === 'stage') onStage(event.stage);
      else if (event.type === 'result') return { type: 'result', suggestion: event.suggestion };
      else return { type: 'error', message: event.message };
    }
    if (done) break;
  }
  return { type: 'error', message: GENERIC_ERROR };
}
