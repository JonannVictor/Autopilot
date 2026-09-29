// "Preencher com IA": the whole analysis flow, independent of React and of the
// transport (today a Route Handler that streams progress; tomorrow the mobile
// API can call the same function).
//
// INPUT → Company Research → Raw Information → AI Extraction → Structured
// Brand Profile → Validation → (User Review → Save happen in the UI and in the
// approve Server Action). Nothing is persisted here.

import { z } from 'zod';
import { AIError } from '@/lib/ai/errors';
import type { AIService } from '@/lib/ai/service';
import { researchCompany, ResearchError, type CompanyResearch } from '@/lib/research/company-research';
import type { FetchedPage } from '@/lib/research/safe-fetch';
import { normalizeWebsiteInput, UnsafeUrlError, WEBSITE_MAX_LENGTH } from '@/lib/research/url-safety';
import { ANALYSIS_NOTES_MAX, type AnalysisStage } from './analysis-constants';
import { ExtractionError } from './extraction/model';
import type { BrandSuggestion } from './extraction/schema';
import { extractBrandSuggestion } from './extraction/service';
import type { ExistingBrand } from './extraction/validate';

// -----------------------------------------------------------------------------
// Input
// -----------------------------------------------------------------------------

export type BrandAnalysisInput = { website: URL; instagram: string | null; notes: string | null };
export type BrandAnalysisField = 'website' | 'instagram' | 'notes';

const INSTAGRAM_HANDLE = /^[a-z0-9._]{1,30}$/i;

/** "@loja", "loja", "instagram.com/loja/", "https://www.instagram.com/loja?igsh=…" → "loja". */
export function normalizeInstagramHandle(raw: string): string | null | undefined {
  const value = raw.trim();
  if (!value) return null;
  const fromUrl = value.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#\s]+)\/?(?:[?#].*)?$/i);
  const handle = (fromUrl ? fromUrl[1] : value).replace(/^@/, '');
  return INSTAGRAM_HANDLE.test(handle) ? handle.toLowerCase() : undefined;
}

const inputSchema = z.object({
  website: z.string().max(WEBSITE_MAX_LENGTH),
  instagram: z.string().max(200).optional().default(''),
  notes: z.string().max(10_000).optional().default(''),
});

export type ParsedAnalysisInput =
  | { ok: true; data: BrandAnalysisInput }
  | { ok: false; fieldErrors: Partial<Record<BrandAnalysisField, string>> };

const WEBSITE_ERRORS: Partial<Record<UnsafeUrlError['reason'], string>> = {
  protocol: 'Use um endereço começando com https:// ou http://.',
  credentials: 'O endereço não pode conter usuário ou senha.',
  port: 'Use o endereço público do site, sem porta.',
  hostname: 'Informe o endereço público do site da empresa.',
  private_address: 'Esse endereço não é um site público.',
};

/** Validates the (untrusted) request body. Unknown keys are ignored. */
export function parseAnalysisInput(body: unknown): ParsedAnalysisInput {
  const shape = inputSchema.safeParse(body);
  if (!shape.success) return { ok: false, fieldErrors: { website: 'Informe o site da empresa.' } };
  const fieldErrors: Partial<Record<BrandAnalysisField, string>> = {};

  let website: URL | null = null;
  if (!shape.data.website.trim()) {
    fieldErrors.website = 'Informe o site da empresa.';
  } else {
    try {
      website = normalizeWebsiteInput(shape.data.website);
    } catch (error) {
      const reason = error instanceof UnsafeUrlError ? error.reason : 'invalid';
      fieldErrors.website = WEBSITE_ERRORS[reason] ?? 'Informe um endereço válido, ex.: https://suaempresa.com.br.';
    }
  }

  const instagram = normalizeInstagramHandle(shape.data.instagram);
  if (instagram === undefined) fieldErrors.instagram = 'Informe o perfil como @suaempresa.';

  const notes = shape.data.notes.trim();
  if (notes.length > ANALYSIS_NOTES_MAX) fieldErrors.notes = `Máximo de ${ANALYSIS_NOTES_MAX} caracteres.`;

  if (!website || Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, data: { website, instagram: instagram ?? null, notes: notes || null } };
}

// -----------------------------------------------------------------------------
// Flow
// -----------------------------------------------------------------------------

export async function analyzeCompany(
  input: BrandAnalysisInput,
  {
    organizationId,
    userId = null,
    existing,
    ai,
    fetchPage,
    signal,
    onStage,
  }: {
    organizationId: string;
    userId?: string | null;
    existing: ExistingBrand;
    /** AI Router entry point: picks the provider/model and records the generations. */
    ai: AIService;
    fetchPage?: (url: URL, options: { signal?: AbortSignal }) => Promise<FetchedPage>;
    signal?: AbortSignal;
    onStage?: (stage: AnalysisStage) => void;
  },
): Promise<BrandSuggestion> {
  onStage?.('preparing');
  onStage?.('researching');
  const research: CompanyResearch = await researchCompany(input, { fetchPage, signal });
  const suggestion = await extractBrandSuggestion(research, {
    ai,
    existing,
    organizationId,
    userId,
    signal,
    onStage,
  });
  onStage?.('finalizing');
  return suggestion;
}

// -----------------------------------------------------------------------------
// Errors shown to the user
// -----------------------------------------------------------------------------

export type AnalysisErrorCode =
  | 'blocked_url'
  | 'unreachable'
  | 'not_html'
  | 'empty'
  | 'not_configured'
  | 'busy'
  | 'ai_failed'
  | 'unexpected';

export const ANALYSIS_ERROR_MESSAGES: Record<AnalysisErrorCode, string> = {
  blocked_url: 'Esse endereço não pode ser analisado. Informe o site público da empresa.',
  unreachable: 'Não conseguimos acessar o site. Confira o endereço e se ele está no ar.',
  not_html: 'O endereço informado não é uma página de site.',
  empty:
    'Não encontramos texto legível no site (alguns sites só mostram conteúdo com JavaScript). Conte um pouco sobre a empresa em "Informações adicionais" e tente de novo.',
  not_configured: 'A análise por IA ainda não está disponível neste ambiente.',
  busy: 'Muitas análises seguidas. Aguarde alguns minutos e tente novamente.',
  ai_failed: 'A IA não conseguiu montar o perfil desta vez. Tente novamente em instantes.',
  unexpected: 'Ocorreu um erro inesperado durante a análise.',
};

export function analysisErrorCode(error: unknown): AnalysisErrorCode {
  if (error instanceof ResearchError) return error.reason;
  if (error instanceof UnsafeUrlError) return 'blocked_url';
  if (error instanceof AIError) {
    // After a fallback, the message reflects what happened to every provider.
    const codes = error.code === 'all_providers_failed' ? error.attempts.map((attempt) => attempt.code) : [error.code];
    if (error.code === 'no_provider_available' || codes.every((code) => code === 'not_configured')) return 'not_configured';
    if (codes.every((code) => code === 'rate_limited')) return 'busy';
    return 'ai_failed';
  }
  if (error instanceof ExtractionError) return 'ai_failed';
  return 'unexpected';
}
