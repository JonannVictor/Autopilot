// The JSON the model must return for the "creative_brief" task (structured
// output). Loose on purpose, like the content and strategy schemas — plain
// strings, every field required, no enums or lengths the providers' JSON
// Schema dialects may reject. validation.ts enforces the closed sets, the
// limits, the brand colors and never trusts these values.

import { z } from 'zod';

export const briefModelOutputSchema = z.object({
  visual_concept: z.string(),
  subject: z.string(),
  environment: z.string(),
  composition: z.string(),
  mood: z.string(),
  lighting: z.string(),
  /** photographic | illustration | 3d_render | flat_graphic */
  style: z.string(),
  /** Hex colors chosen from the brand colors (empty when the brand has none). */
  color_palette: z.array(z.string()),
  /** headline | headline_cta | none */
  text_overlay: z.string(),
  /** top | bottom */
  text_position: z.string(),
  typography_guidance: z.string(),
  /** corner | none */
  logo_usage: z.string(),
  negative_constraints: z.array(z.string()),
  /**
   * Story sequence only: one visual direction per screen, in order (a
   * different scene per screen, same visual family). Empty array otherwise.
   */
  frames: z.array(
    z.object({
      visual_concept: z.string(),
      subject: z.string(),
      environment: z.string(),
      composition: z.string(),
    }),
  ),
});

export type BriefModelOutput = z.infer<typeof briefModelOutputSchema>;
