// Browser side of POST /api/content/generate and /api/content/regenerate:
// reads the NDJSON progress stream. No React here.

import { readJsonError, readNdjson } from '@/components/app/ndjson';
import type { ContentStage } from '@/lib/content/constants';

export type ContentOutcome =
  | { type: 'result'; created: number; planned: number; warnings: string[] }
  | { type: 'error'; message: string; code?: string };

const GENERIC_ERROR = 'Não conseguimos gerar os conteúdos agora.';

type ErrorBody = { message?: string; code?: string };
type StreamEvent =
  | { type: 'stage'; stage: ContentStage }
  | { type: 'result'; created?: number; planned?: number; warnings?: string[] }
  | { type: 'error'; message: string; code?: string };

async function run(path: string, body: object, signal: AbortSignal, onStage: (stage: ContentStage) => void): Promise<ContentOutcome> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!(response.headers.get('content-type') ?? '').includes('ndjson')) {
    // Permission/readiness errors come as JSON; an HTML page means the session ended.
    const data = await readJsonError<ErrorBody>(response);
    if (!data) return { type: 'error', message: 'Sua sessão expirou. Entre novamente.' };
    return { type: 'error', message: data.message ?? GENERIC_ERROR, code: data.code };
  }

  let outcome: ContentOutcome = { type: 'error', message: GENERIC_ERROR };
  await readNdjson<StreamEvent>(response.body!, (event) => {
    if (event.type === 'stage') {
      onStage(event.stage);
      return false;
    }
    outcome =
      event.type === 'result'
        ? { type: 'result', created: event.created ?? 1, planned: event.planned ?? 1, warnings: event.warnings ?? [] }
        : { type: 'error', message: event.message, code: event.code };
    return true;
  });
  return outcome;
}

export function runContentGeneration({ signal, onStage }: { signal: AbortSignal; onStage: (stage: ContentStage) => void }) {
  return run('/api/content/generate', {}, signal, onStage);
}

export function runContentRegeneration({
  contentId,
  signal,
  onStage,
}: {
  contentId: string;
  signal: AbortSignal;
  onStage: (stage: ContentStage) => void;
}) {
  return run('/api/content/regenerate', { contentId }, signal, onStage);
}
