// Brand Extraction: Raw Information (CompanyResearch) → AI Extraction →
// Validation → BrandSuggestion. The model call goes through the AI Router as
// the "brand_analysis" task: the AIService picks the provider/model, falls
// back on failures and records every attempt in ai_generations.

import type { AIService } from '@/lib/ai/service';
import type { AITask, TaskComplexity } from '@/lib/ai/tasks';
import type { CompanyResearch } from '@/lib/research/company-research';
import { buildExtractionUserMessage, EXTRACTION_SYSTEM_PROMPT } from './prompt';
import { modelOutputSchema, type BrandSuggestion } from './schema';
import { validateExtraction, type ExistingBrand } from './validate';

export type ExtractionStage = 'extracting' | 'building';

/** How the Brand Brain is routed: complex task (quality over cost). */
export const BRAND_ANALYSIS_ROUTE = { task: 'brand_analysis', complexity: 'complex' } as const satisfies {
  task: AITask;
  complexity: TaskComplexity;
};

export async function extractBrandSuggestion(
  research: CompanyResearch,
  {
    ai,
    existing,
    organizationId,
    userId = null,
    signal,
    onStage,
  }: {
    ai: AIService;
    existing: ExistingBrand;
    organizationId: string;
    /** Who asked for the analysis (recorded with the generation). */
    userId?: string | null;
    signal?: AbortSignal;
    onStage?: (stage: ExtractionStage) => void;
  },
): Promise<BrandSuggestion> {
  onStage?.('extracting');
  const result = await ai.generateStructured({
    ...BRAND_ANALYSIS_ROUTE,
    schema: modelOutputSchema,
    system: EXTRACTION_SYSTEM_PROMPT,
    prompt: buildExtractionUserMessage(research, existing.organization),
    // Structured extraction from a bounded text: medium effort keeps latency and cost down.
    effort: 'medium',
    maxOutputTokens: 16_000,
    context: {
      organizationId,
      userId,
      feature: 'brand_extraction',
      metadata: {
        website_host: new URL(research.website.finalUrl).hostname,
        pages_read: research.website.pages.length,
        user_notes: Boolean(research.userNotes),
      },
    },
    signal,
  });

  onStage?.('building');
  // Evidence checks, anti-hallucination rules and limits: never trust the model.
  return validateExtraction(result.output, research, existing);
}
