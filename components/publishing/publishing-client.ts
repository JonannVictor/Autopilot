// Browser side of POST /api/publishing/instagram ("Publicar agora") and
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
