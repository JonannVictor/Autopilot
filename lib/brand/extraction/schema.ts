// Brand extraction contracts, in two layers:
//  - ModelOutput: the JSON the model must return (structured output). Every
//    value carries where it came from and a verbatim evidence excerpt, so the
//    validation step can check it instead of trusting the model.
//  - BrandSuggestion: the validated, size-limited result shown for review.
//    Nothing here is saved until the user approves it.

import { z } from 'zod';

/** Where a value came from, as claimed by the model (verified afterwards). */
export const MODEL_SOURCES = ['website', 'user', 'inferred'] as const;

const source = z.enum(MODEL_SOURCES);

const field = z.object({
  value: z.string().nullable(),
  source,
  confidence: z.number(),
  evidence: z.string().nullable(),
});

const item = z.object({
  value: z.string(),
  source,
  confidence: z.number(),
  evidence: z.string().nullable(),
});

export const modelOutputSchema = z.object({
  company: z.object({ name: field, segment: field, city: field, description: field }),
  brand: z.object({
    toneOfVoice: field,
    audience: field,
    context: field,
    persona: z.object({ name: field, description: field, pains: z.array(item), desires: z.array(item) }),
    objectives: z.array(item),
    differentials: z.array(item),
    forbiddenWords: z.array(item),
  }),
  services: z.array(
    z.object({
      name: z.string(),
      description: z.string().nullable(),
      price: z.number().nullable(),
      priceEvidence: z.string().nullable(),
      source,
      confidence: z.number(),
      evidence: z.string().nullable(),
    }),
  ),
  warnings: z.array(z.string()),
});

export type ModelOutput = z.infer<typeof modelOutputSchema>;
export type ModelField = z.infer<typeof field>;
export type ModelItem = z.infer<typeof item>;

// -----------------------------------------------------------------------------
// Validated suggestion (what the review screen receives)
// -----------------------------------------------------------------------------

/**
 * - website: backed by a verbatim excerpt found in the site;
 * - user: backed by what the user typed in "Informações adicionais";
 * - inferred: the AI's interpretation — a suggestion, never a confirmed fact;
 * - existing: already saved in the Brand Brain.
 */
export type SuggestionSource = 'website' | 'user' | 'inferred' | 'existing';

export type Suggested<T> = {
  value: T;
  source: SuggestionSource;
  /** 0–1. Inferred values are capped below 1 by the validation. */
  confidence: number;
  evidence: string | null;
  /** The saved value this suggestion would replace, when different. */
  previous?: T;
};

export type SuggestedText = Suggested<string | null>;
export type SuggestedItem = Suggested<string>;

export type SuggestedService = {
  name: string;
  description: string | null;
  price: number | null;
  source: Extract<SuggestionSource, 'website' | 'user'>;
  confidence: number;
  evidence: string | null;
  /** True when a service with the same name is already registered (not re-created on approval). */
  alreadyRegistered: boolean;
};

export type SuggestedColor = { hex: string; name: string; source: SuggestionSource };

export type BrandSuggestion = {
  company: { name: SuggestedText; segment: SuggestedText; city: SuggestedText; description: SuggestedText };
  brand: {
    toneOfVoice: SuggestedText;
    audience: SuggestedText;
    context: SuggestedText;
    persona: { name: SuggestedText; description: SuggestedText; pains: SuggestedItem[]; desires: SuggestedItem[] };
    objectives: SuggestedItem[];
    differentials: SuggestedItem[];
    forbiddenWords: SuggestedItem[];
  };
  services: SuggestedService[];
  visualIdentity: { colors: SuggestedColor[]; logoUrl: SuggestedText };
  sources: {
    website: { url: string; pagesRead: string[]; pagesFailed: string[] };
    instagram: { handle: string; accessed: false } | null;
    userNotes: boolean;
  };
  warnings: string[];
};
