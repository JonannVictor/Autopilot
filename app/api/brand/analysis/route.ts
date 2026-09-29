// POST /api/brand/analysis — "Preencher com IA". Streams the analysis progress
// as NDJSON ({type:"stage"} … then {type:"result"} or {type:"error"}) so the UI
// never looks frozen. Returns a suggestion only: nothing is saved here; the
// user reviews it and approves through the approveBrandSuggestion Server Action.
//
// Same guards as the Brand Brain Server Actions: same-origin request → session
// → current organization resolved on the server → owner/admin. The URL it
// fetches is user input: see lib/research/url-safety.ts (SSRF). The model is
// chosen by the AI Router (lib/ai): this route never names a provider.

import { NextResponse, type NextRequest } from 'next/server';
import { brandAnalysisLimiter } from '@/lib/ai/limiter';
import { getAIService } from '@/lib/ai/server';
import {
  ANALYSIS_ERROR_MESSAGES,
  analysisErrorCode,
  analyzeCompany,
  parseAnalysisInput,
  type AnalysisErrorCode,
} from '@/lib/brand/analysis';
import { BRAND_ANALYSIS_ROUTE } from '@/lib/brand/extraction/service';
import type { ExistingBrand } from '@/lib/brand/extraction/validate';
import { getBrandProfile, listServices, toBrandProfile } from '@/lib/brand/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canEditBrand } from '@/lib/organization/roles';
import { createClient } from '@/lib/supabase/server';

// Site research (a few seconds) + the model call: up to ~90 s per provider,
// and up to 3 providers when the router has to fall back.
export const maxDuration = 300;

const MAX_BODY_BYTES = 20_000;

function errorResponse(status: number, code: AnalysisErrorCode | 'forbidden' | 'invalid' | 'no_organization', message: string, extra?: object) {
  return NextResponse.json({ type: 'error', code, message, ...extra }, { status, headers: { 'cache-control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  // The session cookie would be sent on cross-site requests too: only our own pages may call this.
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return errorResponse(403, 'forbidden', 'Requisição não permitida.');
  }

  const current = await getCurrentOrganization();
  if (!current) return errorResponse(409, 'no_organization', 'Crie ou selecione uma organização primeiro.');
  if (!canEditBrand(current.role)) {
    return errorResponse(403, 'forbidden', 'Somente proprietários e administradores podem alterar o Brand Brain.');
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return errorResponse(413, 'invalid', 'Informações longas demais.');
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return errorResponse(400, 'invalid', 'Requisição inválida.');
  }
  const input = parseAnalysisInput(body);
  if (!input.ok) return errorResponse(400, 'invalid', 'Revise os campos destacados.', { fieldErrors: input.fieldErrors });

  // No provider with an API key for this task: report it before spending anything.
  const ai = getAIService();
  if (ai.plan(BRAND_ANALYSIS_ROUTE).candidates.length === 0) {
    return errorResponse(503, 'not_configured', ANALYSIS_ERROR_MESSAGES.not_configured);
  }

  const organizationId = current.organization.id;
  const release = brandAnalysisLimiter.acquire(organizationId);
  if (!release) return errorResponse(429, 'busy', ANALYSIS_ERROR_MESSAGES.busy);

  // Existing Brand Brain, read as the user (RLS): merged into the suggestion, never overwritten silently.
  let existing: ExistingBrand;
  try {
    const supabase = await createClient();
    const [profile, services] = await Promise.all([
      getBrandProfile(supabase, organizationId),
      listServices(supabase, organizationId),
    ]);
    const { name, segment, city, description } = current.organization;
    existing = { organization: { name, segment, city, description }, profile: toBrandProfile(profile), services };
  } catch (error) {
    release();
    console.error('[brand-analysis] could not load the Brand Brain', error);
    return errorResponse(500, 'unexpected', ANALYSIS_ERROR_MESSAGES.unexpected);
  }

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
        const suggestion = await analyzeCompany(input.data, {
          organizationId,
          userId: current.user.id,
          existing,
          ai,
          signal: request.signal,
          onStage: (stage) => send({ type: 'stage', stage }),
        });
        send({ type: 'result', suggestion });
      } catch (error) {
        const code = analysisErrorCode(error);
        if (code === 'unexpected' && !request.signal.aborted) console.error('[brand-analysis] failed', error);
        send({ type: 'error', code, message: ANALYSIS_ERROR_MESSAGES[code] });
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
