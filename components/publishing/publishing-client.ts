// Browser side of POST /api/publishing/instagram ("Publicar agora"),
// POST /api/publishing/schedule ("Agendar"), POST /api/publishing/<id>/cancel and
// GET /api/publishing/<id> (its state while it runs). No React here.

import { readJsonError } from '@/components/app/ndjson';
import type { PublicationView } from '@/lib/publishing/types';

export type PublishOutcome = { ok: true; publication: PublicationView } | { ok: false; message: string; code?: string };

const SESSION_ENDED = 'Sua sessão expirou. Entre novamente.';

export async function startPublication(contentId: string): Promise<PublishOutcome> {
  try {
    const response = await fetch('/api/publishing/instagram', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contentId }),
    });
    const body = await readJsonError<{ message?: string; code?: string; publication?: PublicationView }>(response);
    if (!body) return { ok: false, message: SESSION_ENDED };
    if (!response.ok || !body.publication) return { ok: false, message: body.message ?? 'Não conseguimos iniciar a publicação agora.', code: body.code };
    return { ok: true, publication: body.publication };
  } catch {
    return { ok: false, message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}

export async function readPublication(publicationId: string, signal?: AbortSignal): Promise<PublishOutcome> {
  const response = await fetch(`/api/publishing/${publicationId}`, { cache: 'no-store', signal });
  const body = await readJsonError<{ message?: string; publication?: PublicationView }>(response);
  if (!body) return { ok: false, message: SESSION_ENDED };
  if (!response.ok || !body.publication) return { ok: false, message: body.message || 'Não foi possível consultar a publicação.' };
  return { ok: true, publication: body.publication };
}

/** POST /api/publishing/schedule ("Agendar"): a wall-clock time in the organization's zone. */
export async function schedulePublication(contentId: string, scheduledFor: string): Promise<PublishOutcome> {
  try {
    const response = await fetch('/api/publishing/schedule', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contentId, scheduledFor }),
    });
    const body = await readJsonError<{ message?: string; code?: string; publication?: PublicationView }>(response);
    if (!body) return { ok: false, message: SESSION_ENDED };
    if (!response.ok || !body.publication) return { ok: false, message: body.message ?? 'Não conseguimos agendar agora.', code: body.code };
    return { ok: true, publication: body.publication };
  } catch {
    return { ok: false, message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}

/** POST /api/publishing/<id>/cancel ("Cancelar agendamento"). */
export async function cancelScheduledPublication(publicationId: string): Promise<PublishOutcome> {
  try {
    const response = await fetch(`/api/publishing/${publicationId}/cancel`, { method: 'POST' });
    const body = await readJsonError<{ message?: string; code?: string; publication?: PublicationView }>(response);
    if (!body) return { ok: false, message: SESSION_ENDED };
    if (!response.ok || !body.publication) return { ok: false, message: body.message ?? 'Não conseguimos cancelar agora.', code: body.code };
    return { ok: true, publication: body.publication };
  } catch {
    return { ok: false, message: 'Sem conexão com o servidor. Tente novamente.' };
  }
}
