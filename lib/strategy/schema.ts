// The JSON the model must return for the "marketing_strategy" task (structured
// output). Kept loose on purpose — no length/count constraints the providers'
// JSON Schema dialects may reject: validate.ts enforces the limits, trims and
// normalizes, and never trusts these values as they come.

import { z } from 'zod';

const formatPlan = z.object({ purpose: z.string() });

export const strategyModelOutputSchema = z.object({
  objective: z.string(),
  summary: z.string(),
  pillars: z.array(
    z.object({
      name: z.string(),
      description: z.string(),
      percentage: z.number(),
      topics: z.array(z.string()),
      services: z.array(z.string()),
    }),
  ),
  formats: z.object({ post: formatPlan, story: formatPlan, reel: formatPlan }),
  warnings: z.array(z.string()),
});

export type StrategyModelOutput = z.infer<typeof strategyModelOutputSchema>;
