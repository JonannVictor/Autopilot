// Brand Extraction: Raw Information (CompanyResearch) → AI Extraction →
// Validation → BrandSuggestion. Records every model call (success or error)
// through a GenerationRecorder so the cost of a Brand Brain can be measured.

import { estimateCostUsd, logGenerationRecorder, safeRecord, type GenerationRecorder, type TokenUsage } from '@/lib/ai/generations';
import type { CompanyResearch } from '@/lib/research/company-research';
import { ExtractionError, type BrandExtractionModel } from './model';
import { buildExtractionUserMessage, EXTRACTION_SYSTEM_PROMPT } from './prompt';
import type { BrandSuggestion } from './schema';
import { validateExtraction, type ExistingBrand } from './validate';

export type ExtractionStage = 'extracting' | 'building';

export async function extractBrandSuggestion(
  research: CompanyResearch,
  {
    model,
    existing,
    organizationId,
    userId = null,
    recorder = logGenerationRecorder,
    signal,
    onStage,
    now = () => Date.now(),
  }: {
    model: BrandExtractionModel;
    existing: ExistingBrand;
    organizationId: string;
    /** Who asked for the analysis (recorded with the generation). */
    userId?: string | null;
    recorder?: GenerationRecorder;
    signal?: AbortSignal;
    onStage?: (stage: ExtractionStage) => void;
    now?: () => number;
  },
): Promise<BrandSuggestion> {
  onStage?.('extracting');
  const started = now();
  let servedModel = model.model;
  let usage: TokenUsage | null = null;
  let errorCode: string | null = null;

  try {
    const result = await model.extract({
      system: EXTRACTION_SYSTEM_PROMPT,
      user: buildExtractionUserMessage(research, existing.organization),
      signal,
    });
    servedModel = result.model;
    usage = result.usage;

    onStage?.('building');
    return validateExtraction(result.output, research, existing);
  } catch (error) {
    if (error instanceof ExtractionError) {
      errorCode = error.code;
      usage = error.usage ?? usage;
      servedModel = error.servedModel ?? servedModel;
    } else {
      errorCode = signal?.aborted ? 'aborted' : 'unexpected';
    }
    throw error;
  } finally {
    await safeRecord(recorder, {
      feature: 'brand_extraction',
      organizationId,
      userId,
      provider: model.provider,
      model: servedModel,
      requestedModel: model.model,
      usage,
      costUsd: estimateCostUsd(servedModel, usage),
      durationMs: Math.max(0, now() - started),
      status: errorCode ? 'error' : 'success',
      errorCode,
      metadata: {
        website_host: new URL(research.website.finalUrl).hostname,
        pages_read: research.website.pages.length,
        user_notes: Boolean(research.userNotes),
      },
    });
  }
}
