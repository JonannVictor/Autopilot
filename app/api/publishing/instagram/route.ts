// POST /api/publishing/instagram — "Publicar agora": publishes one approved
// content with its approved creative on the organization's Instagram account,
// and answers 202 right away; the publication continues in the background
// (after(), within maxDuration) and the card follows it with
// GET /api/publishing/<id>. Reloading the page shows "Publicando…" because the
// state lives in the database.
//
// Body: {"contentId": "<uuid>"}. Order of checks: same origin → session →
// organization → owner/admin → body → content, current creative, account and
// existing publication of THIS organization (read as the user: RLS) →
// checkPublishable() (approved, creative approved and up to date, format,
// file, caption, account) → configuration → atomic reservation (database:
// one live publication per content and platform, and the trigger checks the
// same rules again) → 202. Ids from the body are only used together with the
// organization resolved on the server.

import { after, type NextRequest } from 'next/server';
import { contentErrorResponse } from '@/lib/content/http';
import { getContentItem } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { listContentCreatives } from '@/lib/creative/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canPublish } from '@/lib/organization/roles';
import { PUBLISHING_ERROR_MESSAGES, PublishingError, type PublishingErrorCode } from '@/lib/publishing/errors';
import { getLivePublication, getSocialAccount, reservePublication } from '@/lib/publishing/repository';
import { getPublishingDeps } from '@/lib/publishing/server';
import { checkPublishable, runPublication } from '@/lib/publishing/service';
import { publicationView, publishRequestSchema } from '@/lib/publishing/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const maxDuration = 300;

const STATUS: Partial<Record<PublishingErrorCode, number>> = {
  not_configured: 503,
  forbidden: 403,
  not_found: 404,
  already_published: 409,
  in_progress: 409,
};

function fail(code: PublishingErrorCode) {
  // Preconditions the user can fix (approve, reconnect…) are 409; unknown failures 500.
  return contentErrorResponse(STATUS[code] ?? (code === 'unexpected' ? 500 : 409), code, PUBLISHING_ERROR_MESSAGES[code]);
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return contentErrorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canPublish(current.role)) return contentErrorResponse(403, 'forbidden', 'Somente proprietários e administradores podem publicar.');

  const body = publishRequestSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return contentErrorResponse(400, 'invalid_request', 'Pedido inválido.');

  const organizationId = current.organization.id;
  const supabase = await createClient();

  // Read as the user: another organization's content is simply not found.
  let item, creatives, account, existing;
  try {
    [item, creatives, account, existing] = await Promise.all([
      getContentItem(supabase, organizationId, body.data.contentId),
      listContentCreatives(supabase, organizationId, body.data.contentId),
      getSocialAccount(supabase, organizationId, 'instagram'),
      getLivePublication(supabase, organizationId, body.data.contentId, 'instagram'),
    ]);
  } catch (error) {
    console.error('[publishing] could not load the inputs', error);
    return fail('unexpected');
  }
  if (!item) return fail('not_found');

  const currentCreative = creatives.find((creative) => creative.isCurrent) ?? null;
  let plan;
  try {
    plan = checkPublishable({
      content: { id: item.id, status: item.status, format: item.format, caption: item.caption, fingerprint: creativeFingerprint(item) },
      creative: currentCreative,
      account,
      existing,
    });
  } catch (error) {
    if (error instanceof PublishingError) return fail(error.code);
    throw error;
  }

  const admin = createAdminClient();
  const deps = admin ? getPublishingDeps(admin) : null;
  if (!admin || !deps) return fail('not_configured');

  let publication;
  try {
    publication = await reservePublication(admin, {
      organizationId,
      contentId: item.id,
      creativeId: plan.creative.id,
      socialAccountId: plan.account.id,
      platform: 'instagram',
      format: plan.format,
      requestedBy: current.user.id,
    });
    if (!publication) {
      // Lost the race to another click/request, or it went out meanwhile.
      const live = await getLivePublication(admin, organizationId, item.id, 'instagram');
      return fail(live?.status === 'published' ? 'already_published' : 'in_progress');
    }
  } catch (error) {
    if (error instanceof PublishingError) return fail(error.code);
    console.error('[publishing] could not reserve', error);
    return fail('unexpected');
  }

  const reserved = publication;
  after(() => runPublication({ publication: reserved, plan, creativeOrigin: { provider: currentCreative?.provider ?? null, model: currentCreative?.model ?? null } }, deps));

  return Response.json({ publication: publicationView(reserved) }, { status: 202, headers: { 'cache-control': 'no-store' } });
}
