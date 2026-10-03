// POST /api/publishing/schedule — "Agendar": schedules one approved content
// (with its approved creative) on the organization's Instagram account for a
// date and time, or moves an existing schedule to a new time. Nothing is sent
// to the platform here: the scheduler publishes it when the time comes
// (lib/scheduler), with the same Publishing Engine as "Publicar agora".
//
// Body: {"contentId": "<uuid>", "scheduledFor": "YYYY-MM-DDTHH:mm"} — a
// wall-clock time in the ORGANIZATION's time zone (never the server's).
// Order of checks: same origin → session → organization → owner/admin → body
// → content, current creative, account, live publication and time zone of
// THIS organization (read as the user: RLS) → checkPublishable() → time
// (5 min to 90 days ahead) → configuration → schedule (database: one live
// publication per content and platform; the trigger checks readiness again).

import type { NextRequest } from 'next/server';
import { contentErrorResponse } from '@/lib/content/http';
import { getContentItem } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { listContentCreatives } from '@/lib/creative/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canPublish } from '@/lib/organization/roles';
import { PUBLISHING_ERROR_MESSAGES, PublishingError, type PublishingErrorCode } from '@/lib/publishing/errors';
import { getLivePublication, getSocialAccount } from '@/lib/publishing/repository';
import { isInstagramConfigured } from '@/lib/publishing/server';
import { checkPublishable } from '@/lib/publishing/service';
import { publicationView } from '@/lib/publishing/validation';
import { SCHEDULING_ERROR_MESSAGES } from '@/lib/scheduler/errors';
import { getOrganizationTimeZone, schedulePublication } from '@/lib/scheduler/repository';
import { checkScheduleTime, SCHEDULE_TIME_MESSAGES, scheduleRequestSchema } from '@/lib/scheduler/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

const STATUS: Partial<Record<PublishingErrorCode, number>> = {
  not_configured: 503,
  forbidden: 403,
  not_found: 404,
  already_published: 409,
  in_progress: 409,
};

function fail(code: PublishingErrorCode) {
  return contentErrorResponse(STATUS[code] ?? (code === 'unexpected' ? 500 : 409), code, PUBLISHING_ERROR_MESSAGES[code]);
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return contentErrorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canPublish(current.role)) return contentErrorResponse(403, 'forbidden', 'Somente proprietários e administradores podem agendar publicações.');

  const body = scheduleRequestSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return contentErrorResponse(400, 'invalid_request', 'Pedido inválido.');

  const organizationId = current.organization.id;
  const supabase = await createClient();

  // Read as the user: another organization's content is simply not found.
  let item, creatives, account, existing, zone;
  try {
    [item, creatives, account, existing, zone] = await Promise.all([
      getContentItem(supabase, organizationId, body.data.contentId),
      listContentCreatives(supabase, organizationId, body.data.contentId),
      getSocialAccount(supabase, organizationId, 'instagram'),
      getLivePublication(supabase, organizationId, body.data.contentId, 'instagram'),
      getOrganizationTimeZone(supabase, organizationId),
    ]);
  } catch (error) {
    console.error('[scheduler] could not load the inputs', error);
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
      // A scheduled, waiting or failed publication can be moved to a new time; a running or published one cannot.
      existing: existing && (existing.status === 'publishing' || existing.status === 'published') ? existing : null,
    });
  } catch (error) {
    if (error instanceof PublishingError) return fail(error.code);
    throw error;
  }

  const time = checkScheduleTime(body.data.scheduledFor, zone, new Date());
  if ('problem' in time) return contentErrorResponse(400, 'invalid_time', SCHEDULE_TIME_MESSAGES[time.problem]);

  const admin = createAdminClient();
  if (!admin || !isInstagramConfigured()) return fail('not_configured');

  let publication;
  try {
    publication = await schedulePublication(admin, {
      organizationId,
      contentId: item.id,
      creativeId: plan.creative.id,
      socialAccountId: plan.account.id,
      platform: 'instagram',
      format: plan.format,
      requestedBy: current.user.id,
      scheduledFor: time.at,
    });
  } catch (error) {
    if (error instanceof PublishingError) return fail(error.code);
    console.error('[scheduler] could not schedule', error);
    return fail('unexpected');
  }
  if (!publication) return contentErrorResponse(409, 'already_running', SCHEDULING_ERROR_MESSAGES.already_running);

  console.info(
    '[scheduler] scheduled',
    JSON.stringify({ publicationId: publication.id, organizationId, contentId: item.id, accountId: plan.account.id, scheduledFor: publication.scheduledFor }),
  );
  return Response.json({ publication: publicationView(publication) }, { headers: { 'cache-control': 'no-store' } });
}
