// POST /api/content/generate — Content Engine. Plans the next week of the
// active strategy (formats from the configured frequency, pillars from the
// strategy percentages over the cycle, days spread over the week), has the AI
// write each piece and saves them as drafts. Nothing is approved, scheduled or
// published here.
//
// Guards, in order: same-origin request → session → current organization
// resolved on the server → role → Brand Brain ready → active strategy → a week
// left to plan → AI available → per-organization limit. The request body is
// ignored: everything comes from the database, read and written as the user
// (RLS). The model is chosen by the AI Router.

import type { NextRequest } from 'next/server';
import { contentLimiter } from '@/lib/ai/limiter';
import { getAIService } from '@/lib/ai/server';
import { CONTENT_ROUTE, planNextBatch, writeContent } from '@/lib/content/engine';
import { CONTENT_ERROR_MESSAGES, contentErrorCode } from '@/lib/content/errors';
import { contentErrorResponse, ndjsonStream } from '@/lib/content/http';
import { loadContentInputs, type LoadedContentInputs } from '@/lib/content/inputs';
import { insertContentDrafts } from '@/lib/content/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canWorkOnContentDrafts } from '@/lib/organization/roles';
import { strategyReadiness } from '@/lib/strategy/readiness';
import { createClient } from '@/lib/supabase/server';

// Parallel model calls (up to ~90 s per provider, up to 3 providers on fallback).
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  // The session cookie would be sent on cross-site requests too: only our own pages may call this.
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return contentErrorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canWorkOnContentDrafts(current.role)) {
    return contentErrorResponse(403, 'forbidden', 'Você não tem permissão para gerar conteúdos.');
  }
  const organizationId = current.organization.id;
  const supabase = await createClient();

  let inputs: LoadedContentInputs;
  try {
    inputs = await loadContentInputs(supabase, organizationId);
  } catch (error) {
    console.error('[content] could not load the inputs', error);
    return contentErrorResponse(500, 'unexpected', CONTENT_ERROR_MESSAGES.unexpected);
  }
  if (!inputs.ok && inputs.reason === 'no_organization') {
    return contentErrorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  }

  const context = inputs.context;
  const readiness = strategyReadiness(context);
  if (!readiness.ready) {
    return contentErrorResponse(409, 'incomplete_brand', CONTENT_ERROR_MESSAGES.incomplete_brand, { missing: readiness.missing });
  }
  if (!inputs.ok) return contentErrorResponse(409, 'no_strategy', CONTENT_ERROR_MESSAGES.no_strategy);

  const plan = planNextBatch(inputs, new Date());
  if (!plan) return contentErrorResponse(409, 'cycle_complete', CONTENT_ERROR_MESSAGES.cycle_complete);

  // No provider with an API key for this task: report it before spending anything.
  const ai = getAIService();
  if (ai.plan(CONTENT_ROUTE).candidates.length === 0) {
    return contentErrorResponse(503, 'not_configured', CONTENT_ERROR_MESSAGES.not_configured);
  }

  const release = contentLimiter.acquire(organizationId);
  if (!release) return contentErrorResponse(429, 'busy', CONTENT_ERROR_MESSAGES.busy);

  const { strategy } = inputs;
  return ndjsonStream(async (send) => {
    try {
      send({ type: 'stage', stage: 'preparing', window: plan.window, planned: plan.slots.length });
      const written = await writeContent(
        { ...inputs, slots: plan.slots },
        { ai, userId: current.user.id, signal: request.signal, onStage: (stage) => send({ type: 'stage', stage }) },
      );
      // Cancelled while the model answered: save nothing the user no longer waits for.
      request.signal.throwIfAborted();
      send({ type: 'stage', stage: 'saving' });
      const items = await insertContentDrafts(supabase, organizationId, strategy.id, written);
      send({ type: 'result', created: items.length, planned: plan.slots.length, window: plan.window, warnings: written.warnings });
    } catch (error) {
      const code = contentErrorCode(error);
      if (code === 'unexpected' && !request.signal.aborted) console.error('[content] generation failed', error);
      send({ type: 'error', code, message: CONTENT_ERROR_MESSAGES[code] });
    }
  }, release);
}
