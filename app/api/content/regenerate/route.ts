// POST /api/content/regenerate — rewrites ONE draft for the same slot (format,
// pillar, planned day) with the AI; the new version must differ from the
// current one. Only drafts of the active strategy can be regenerated: an
// approved piece or one planned by an older strategy is left alone.
//
// Body: {"contentId": "<uuid>"} — only used together with the organization
// resolved on the server. Same guards and NDJSON progress as
// /api/content/generate.

import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { contentRegenerationLimiter } from '@/lib/ai/limiter';
import { getAIService } from '@/lib/ai/server';
import { CONTENT_FORMATS, type ContentFormat } from '@/lib/content/constants';
import { CONTENT_ROUTE, regenerateContentDraft } from '@/lib/content/engine';
import { CONTENT_ERROR_MESSAGES, contentErrorCode } from '@/lib/content/errors';
import { contentErrorResponse, ndjsonStream } from '@/lib/content/http';
import { loadContentInputs, type LoadedContentInputs } from '@/lib/content/inputs';
import { getContentItem, replaceContentDraft } from '@/lib/content/repository';
import { storyFormatOfScript } from '@/lib/content/story';
import type { ContentItem } from '@/lib/content/types';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canWorkOnContentDrafts } from '@/lib/organization/roles';
import { createClient } from '@/lib/supabase/server';

export const maxDuration = 300;

const bodySchema = z.object({ contentId: z.uuid() });

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return contentErrorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canWorkOnContentDrafts(current.role)) {
    return contentErrorResponse(403, 'forbidden', 'Você não tem permissão para regenerar conteúdos.');
  }

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return contentErrorResponse(400, 'invalid_request', 'Conteúdo inválido.');

  const organizationId = current.organization.id;
  const supabase = await createClient();

  let inputs: LoadedContentInputs;
  let item: ContentItem | null;
  try {
    [inputs, item] = await Promise.all([loadContentInputs(supabase, organizationId), getContentItem(supabase, organizationId, body.data.contentId)]);
  } catch (error) {
    console.error('[content] could not load the inputs', error);
    return contentErrorResponse(500, 'unexpected', CONTENT_ERROR_MESSAGES.unexpected);
  }
  if (!inputs.ok) {
    if (inputs.reason === 'no_organization') return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
    return contentErrorResponse(409, 'no_strategy', CONTENT_ERROR_MESSAGES.no_strategy);
  }

  // Another organization's id, a non-draft, an older strategy or a pillar the strategy no longer has: same answer.
  const { strategy } = inputs;
  const pillar = item?.pillar ?? '';
  if (
    !item ||
    item.status !== 'draft' ||
    item.strategyId !== strategy.id ||
    !CONTENT_FORMATS.includes(item.format as ContentFormat) ||
    !strategy.pillars.some((candidate) => candidate.name === pillar)
  ) {
    return contentErrorResponse(409, 'not_regenerable', CONTENT_ERROR_MESSAGES.not_regenerable);
  }

  const ai = getAIService();
  if (ai.plan(CONTENT_ROUTE).candidates.length === 0) {
    return contentErrorResponse(503, 'not_configured', CONTENT_ERROR_MESSAGES.not_configured);
  }

  const release = contentRegenerationLimiter.acquire(organizationId);
  if (!release) return contentErrorResponse(429, 'busy', CONTENT_ERROR_MESSAGES.busy);

  const target = item;
  const entry = inputs.history.find((candidate) => candidate.id === target.id);
  const serviceName = inputs.context.services.find((service) => service.id === target.serviceId)?.name ?? null;

  return ndjsonStream(async (send) => {
    try {
      send({ type: 'stage', stage: 'preparing' });
      const draft = await regenerateContentDraft(
        {
          ...inputs,
          item: {
            id: target.id,
            format: target.format as ContentFormat,
            // The slot's story format: recorded at generation; older drafts
            // derive it from the current script (3 screens = sequence, else
            // single informative screen).
            storyFormat: target.format === 'story' ? (target.generation?.storyFormat ?? storyFormatOfScript(target.script)) : null,
            pillar,
            topic: target.topic,
            title: target.title,
            status: target.status,
            plannedDate: target.plannedDate,
            strategyId: target.strategyId,
            serviceId: target.serviceId,
            suggestedTopic: entry?.suggestedTopic ?? target.generation?.suggestedTopic ?? null,
            contentHash: entry?.contentHash ?? null,
            serviceName,
          },
        },
        { ai, userId: current.user.id, signal: request.signal, onStage: (stage) => send({ type: 'stage', stage }) },
      );
      request.signal.throwIfAborted();
      send({ type: 'stage', stage: 'saving' });
      const saved = await replaceContentDraft(supabase, organizationId, target.id, draft, { generatedAt: new Date().toISOString() });
      send({ type: 'result', contentId: saved.id, warnings: draft.warnings });
    } catch (error) {
      // Approved, deleted or edited into another state while the model answered.
      if (error instanceof RecordNotWritableError) {
        send({ type: 'error', code: 'not_regenerable', message: CONTENT_ERROR_MESSAGES.not_regenerable });
        return;
      }
      const code = contentErrorCode(error);
      if (code === 'unexpected' && !request.signal.aborted) console.error('[content] regeneration failed', error);
      send({ type: 'error', code, message: CONTENT_ERROR_MESSAGES[code] });
    }
  }, release);
}
