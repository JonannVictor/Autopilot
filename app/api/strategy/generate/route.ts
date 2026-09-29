// POST /api/strategy/generate — Strategy Engine. Generates a strategy from the
// Brand Context and saves it as the organization's draft (the previous draft,
// if any, is archived). Nothing becomes active here: the owner/admin reviews
// the draft on /strategy and activates it through a Server Action.
//
// Streams progress as NDJSON ({type:"stage"} … then {type:"result"} or
// {type:"error"}), like /api/brand/analysis, so the UI never looks frozen and
// the mobile app can reuse it. Guards, in order: same-origin request → session
// → current organization resolved on the server → owner/admin → Brand Brain
// ready → AI available → per-organization limit. The draft is written with the
// user's client (RLS); the model is chosen by the AI Router.

import { NextResponse, type NextRequest } from 'next/server';
import { strategyLimiter } from '@/lib/ai/limiter';
import { getAIService } from '@/lib/ai/server';
import type { BrandContext } from '@/lib/ai/types';
import { loadBrandContext } from '@/lib/brand/context';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canManageStrategy } from '@/lib/organization/roles';
import { generateStrategy, STRATEGY_ROUTE } from '@/lib/strategy/engine';
import { STRATEGY_ERROR_MESSAGES, strategyErrorCode, type StrategyGenerationErrorCode } from '@/lib/strategy/errors';
import { strategyReadiness } from '@/lib/strategy/readiness';
import { createStrategyDraft } from '@/lib/strategy/repository';
import { createClient } from '@/lib/supabase/server';

// One model call (up to ~90 s per provider, up to 3 providers on fallback).
export const maxDuration = 300;

function errorResponse(
  status: number,
  code: StrategyGenerationErrorCode | 'forbidden' | 'no_organization',
  message: string,
  extra?: object,
) {
  return NextResponse.json({ type: 'error', code, message, ...extra }, { status, headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  // The session cookie would be sent on cross-site requests too: only our own pages may call this.
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return errorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return errorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canManageStrategy(current.role)) {
    return errorResponse(403, 'forbidden', 'Somente proprietários e administradores podem gerar a estratégia.');
  }
  const organizationId = current.organization.id;
  const supabase = await createClient();

  // The request body is ignored: everything comes from the Brand Brain, read as the user (RLS).
  let context: BrandContext | null;
  try {
    context = await loadBrandContext(supabase, organizationId);
  } catch (error) {
    console.error('[strategy] could not load the Brand Context', error);
    return errorResponse(500, 'unexpected', STRATEGY_ERROR_MESSAGES.unexpected);
  }
  if (!context) return errorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');

  const readiness = strategyReadiness(context);
  if (!readiness.ready) {
    return errorResponse(409, 'incomplete_brand', STRATEGY_ERROR_MESSAGES.incomplete_brand, { missing: readiness.missing });
  }

  // No provider with an API key for this task: report it before spending anything.
  const ai = getAIService();
  if (ai.plan(STRATEGY_ROUTE).candidates.length === 0) {
    return errorResponse(503, 'not_configured', STRATEGY_ERROR_MESSAGES.not_configured);
  }

  const release = strategyLimiter.acquire(organizationId);
  if (!release) return errorResponse(429, 'busy', STRATEGY_ERROR_MESSAGES.busy);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: object) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // Client went away: nothing to send to.
        }
      };
      try {
        send({ type: 'stage', stage: 'preparing' });
        const generated = await generateStrategy(context, {
          ai,
          userId: current.user.id,
          signal: request.signal,
          onStage: (stage) => send({ type: 'stage', stage }),
        });
        // Cancelled while the model answered: save nothing the user no longer waits for.
        request.signal.throwIfAborted();
        send({ type: 'stage', stage: 'saving' });
        const draft = await createStrategyDraft(supabase, organizationId, generated);
        send({ type: 'result', strategyId: draft.id, version: draft.version });
      } catch (error) {
        const code = strategyErrorCode(error);
        if (code === 'unexpected' && !request.signal.aborted) console.error('[strategy] generation failed', error);
        send({ type: 'error', code, message: STRATEGY_ERROR_MESSAGES[code] });
      } finally {
        release();
        try {
          controller.close();
        } catch {
          // Already closed by a disconnect.
        }
      }
    },
  });

  return new Response(stream, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
  });
}
