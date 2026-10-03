// POST /api/publishing/<id>/cancel — "Cancelar agendamento": cancels a
// publication that has not started (scheduled, waiting for a retry, or failed).
// One that is being published or was published cannot be cancelled. Order:
// same origin → session → organization → owner/admin → id → the publication
// of THIS organization (read as the user: RLS) → cancel (backend, only while
// it is still cancellable, in one statement).

import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { contentErrorResponse } from '@/lib/content/http';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canPublish } from '@/lib/organization/roles';
import { PUBLISHING_ERROR_MESSAGES } from '@/lib/publishing/errors';
import { getPublication } from '@/lib/publishing/repository';
import { publicationView } from '@/lib/publishing/validation';
import { SCHEDULING_ERROR_MESSAGES } from '@/lib/scheduler/errors';
import { cancelPublication } from '@/lib/scheduler/repository';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return contentErrorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canPublish(current.role)) return contentErrorResponse(403, 'forbidden', 'Somente proprietários e administradores podem cancelar agendamentos.');

  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return contentErrorResponse(400, 'invalid_request', 'Publicação inválida.');

  const organizationId = current.organization.id;
  try {
    const publication = await getPublication(await createClient(), organizationId, id.data);
    if (!publication) return contentErrorResponse(404, 'not_found', 'Publicação não encontrada.');

    const admin = createAdminClient();
    if (!admin) return contentErrorResponse(503, 'not_configured', PUBLISHING_ERROR_MESSAGES.not_configured);
    const cancelled = await cancelPublication(admin, organizationId, publication.id);
    if (!cancelled) return contentErrorResponse(409, 'not_cancellable', SCHEDULING_ERROR_MESSAGES.not_cancellable);

    console.info('[scheduler] cancelled', JSON.stringify({ publicationId: cancelled.id, organizationId, contentId: cancelled.contentId, from: publication.status }));
    return Response.json({ publication: publicationView(cancelled) }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    console.error('[scheduler] cancel failed', error);
    return contentErrorResponse(500, 'unexpected', 'Não foi possível cancelar agora. Tente novamente.');
  }
}
