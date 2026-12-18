// POST /api/creatives — starts a creative (image) version of one content item
// and answers 202 right away; the generation continues in the background
// (after(), within maxDuration) and the card follows it with
// GET /api/creatives/<id>. Reloading the page shows the version still
// "generating" because the state lives in the database.
//
// Body: {"contentId": "<uuid>", "quality"?: "standard" | "high",
//        "sourceCreativeId"?: "<uuid>"}
//  - quality "standard": fast model; "high": the higher-quality model;
//  - sourceCreativeId: recompose that version with the content's current text
//    and logo. A single frame reuses its base image (no new image generation,
//    no image cost); a story sequence generates a new image per screen.
//
// Order of checks: same origin → session → organization → role → body →
// the content of THIS organization (read as the user: RLS) → format →
// configuration → cost limiter → backend creates the "generating" version
// (at most one per content: unique index) → 202. Ids from the body are only
// used together with the organization resolved on the server.

import { after, type NextRequest } from 'next/server';
import { z } from 'zod';
import { creativeLimiter } from '@/lib/ai/limiter';
import { getImageService } from '@/lib/ai/image/server';
import { loadBrandContext } from '@/lib/brand/context';
import { getContentItem } from '@/lib/content/repository';
import { CREATIVE_ERROR_MESSAGES, CreativeError, type CreativeErrorCode } from '@/lib/creative/errors';
import { planCreative } from '@/lib/creative/planner';
import { expireStaleGenerations, getCreative, insertGeneratingCreative } from '@/lib/creative/repository';
import { getCreativeDeps } from '@/lib/creative/server';
import { BRIEF_ROUTE, runCreativeJob } from '@/lib/creative/service';
import { contentErrorResponse } from '@/lib/content/http';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canWorkOnContentDrafts } from '@/lib/organization/roles';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

export const maxDuration = 300;

const bodySchema = z.object({
  contentId: z.uuid(),
  quality: z.enum(['standard', 'high']).default('standard'),
  sourceCreativeId: z.uuid().nullish(),
});

const STATUS: Partial<Record<CreativeErrorCode, number>> = {
  not_configured: 503,
  busy: 429,
  already_generating: 409,
  unsupported_format: 409,
  not_found: 404,
  not_recomposable: 409,
};

function fail(code: CreativeErrorCode) {
  return contentErrorResponse(STATUS[code] ?? 500, code, CREATIVE_ERROR_MESSAGES[code]);
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return contentErrorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  // Every member works on content (like regenerating a draft); approving the creative is owner/admin.
  if (!canWorkOnContentDrafts(current.role)) {
    return contentErrorResponse(403, 'forbidden', 'Você não tem permissão para gerar criativos.');
  }

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return contentErrorResponse(400, 'invalid_request', 'Pedido inválido.');
  const { contentId, quality, sourceCreativeId } = body.data;

  const organizationId = current.organization.id;
  const supabase = await createClient();

  // Read as the user: another organization's content (or source version) is simply not found.
  let item;
  let context;
  let source = null;
  try {
    [item, context, source] = await Promise.all([
      getContentItem(supabase, organizationId, contentId),
      loadBrandContext(supabase, organizationId),
      sourceCreativeId ? getCreative(supabase, organizationId, sourceCreativeId) : null,
    ]);
  } catch (error) {
    console.error('[creative] could not load the inputs', error);
    return fail('unexpected');
  }
  if (!item || !context) return fail('not_found');
  if (sourceCreativeId && (!source || source.contentId !== item.id || !['ready', 'approved'].includes(source.status) || !source.baseStoragePath || !source.brief)) {
    return fail('not_recomposable');
  }

  let plan;
  try {
    plan = planCreative(item, context);
  } catch (error) {
    if (error instanceof CreativeError) return fail(error.code);
    throw error;
  }

  // The backend writes (rows, files) need the service role; a new image needs both AI services.
  const admin = createAdminClient();
  if (!admin) return fail('not_configured');
  const deps = getCreativeDeps(admin);
  // A new image needs the image service (and, for a fresh brief, the text
  // model). Recomposing a story sequence generates one image per screen.
  const generatesImages = !source || plan.frames.length > 1;
  if (generatesImages && !getImageService().plan(quality)) return fail('not_configured');
  if (!source && deps.ai.plan(BRIEF_ROUTE).candidates.length === 0) return fail('not_configured');

  const release = creativeLimiter.acquire(organizationId);
  if (!release) return fail('busy');

  let creative;
  try {
    await expireStaleGenerations(admin, organizationId, item.id);
    creative = await insertGeneratingCreative(admin, { organizationId, contentId: item.id, preset: plan.preset, createdBy: current.user.id });
  } catch (error) {
    release();
    if (error instanceof CreativeError) return fail(error.code);
    console.error('[creative] could not start', error);
    return fail('unexpected');
  }

  const serviceName = context.services.find((service) => service.id === item.serviceId)?.name ?? null;
  after(async () => {
    try {
      await runCreativeJob(
        {
          creative,
          plan,
          context,
          content: {
            format: item.format,
            pillar: item.pillar,
            objective: item.objective,
            topic: item.topic,
            concept: item.concept,
            title: item.title,
            caption: item.caption,
            script: item.script,
            cta: item.cta,
            visualBrief: item.visualBrief,
            serviceName,
          },
          quality,
          userId: current.user.id,
          source,
        },
        deps,
      );
    } finally {
      release();
    }
  });

  return Response.json(
    { creativeId: creative.id, version: creative.version, status: creative.status },
    { status: 202, headers: { 'cache-control': 'no-store' } },
  );
}
