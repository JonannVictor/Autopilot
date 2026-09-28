// Brand Brain size limits, shared by server validation and form inputs (client).
// The database repeats them as CHECK constraints (migration 0010).

export const BRAND_LIMITS = {
  toneOfVoice: 500,
  audience: 1000,
  context: 4000,
  logoUrl: 2048,
  personaName: 80,
  personaDescription: 1000,
  personaItems: { items: 8, length: 160 },
  objectives: { items: 10, length: 80 },
  differentials: { items: 12, length: 200 },
  forbiddenWords: { items: 50, length: 60 },
  colors: 10,
  colorName: 40,
  serviceName: 160,
  serviceDescription: 1000,
} as const;

export type ListLimit = { items: number; length: number };
