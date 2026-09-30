// The JSON the model must return for the "content_planning" task (structured
// output). Kept loose on purpose, like the strategy schema — plain strings, no
// length/enum constraints the providers' JSON Schema dialects may reject, and
// every field required (empty string = not applicable). validate.ts enforces
// the limits, the slot plan, the Brand Brain and never trusts these values.

import { z } from 'zod';

export const contentPieceSchema = z.object({
  /** Which planned slot this piece fills. */
  slot: z.number(),
  topic: z.string(),
  objective: z.string(),
  /** Exact name of an active service, or "". */
  service: z.string(),
  concept: z.string(),
  title: z.string(),
  caption: z.string(),
  script: z.string(),
  cta: z.string(),
  visualBrief: z.string(),
});

export const contentModelOutputSchema = z.object({ items: z.array(contentPieceSchema) });

export type ContentModelPiece = z.infer<typeof contentPieceSchema>;
export type ContentModelOutput = z.infer<typeof contentModelOutputSchema>;
