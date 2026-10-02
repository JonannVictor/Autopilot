// Browser side of POST /api/creatives (start a version) and
// GET /api/creatives/<id> (its state while it generates). No React here.

import { readJsonError } from '@/components/app/ndjson';
import type { CreativeQuality, CreativeStatus } from '@/lib/creative/types';

export type StartOutcome = { ok: true; creativeId: string; version: number } | { ok: false; message: string; code?: string };

export type CreativeState = { ok: true; status: CreativeStatus; message: string | null } | { ok: false; message: string };

const SESSION_ENDED = 'Sua sessão expirou. Entre novamente.';

export async function startCreative({
  contentId,
  quality = 'standard',
  sourceCreativeId = null,
}: {
  contentId: string;
  quality?: CreativeQuality;
  sourceCreativeId?: string | null;
}): Promise<StartOutcome> {
  try {
    const response = await fetch('/api/creatives', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contentId, quality, sourceCreativeId }),
    });
    const body = await readJsonError<{ message?: string; code?: string; creativeId?: string; version?: number }>(response);
    if (!body) return { ok: false, message: SESSION_ENDED };
    if (!response.ok || !body.creativeId) return { ok: false, message: body.message ?? 'Não conseguimos iniciar o criativo agora.', code: body.code };
    return { ok: true, creativeId: body.creativeId, version: body.version ?? 0 };
  } catch {
    return { ok: false, message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}

export async function readCreativeState(creativeId: string, signal?: AbortSignal): Promise<CreativeState> {
  const response = await fetch(`/api/creatives/${creativeId}`, { cache: 'no-store', signal });
  const body = await readJsonError<{ message?: string; status?: CreativeStatus }>(response);
  if (!body) return { ok: false, message: SESSION_ENDED };
  if (!response.ok || !body.status) return { ok: false, message: body.message || 'Não foi possível consultar o criativo.' };
  return { ok: true, status: body.status, message: body.message || null };
}
