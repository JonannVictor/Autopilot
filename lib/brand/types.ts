// Brand Brain types, in three layers:
//  - persisted rows: generated from the schema (types/database.ts), snake_case;
//  - domain: what the app works with (camelCase, jsonb columns parsed);
//  - AI context: what future AI modules receive (lib/ai/types.ts → BrandContext).

import type { Tables } from '@/types/database';

// Persisted ---------------------------------------------------------------------

export type BrandProfileRow = Tables<'brand_profiles'>;
export type ServiceRow = Tables<'services'>;
export type OrganizationSettingsRow = Tables<'organization_settings'>;

// Domain ------------------------------------------------------------------------

/** One entry of brand_profiles.colors (jsonb array). */
export type BrandColor = { hex: string; name: string };

/** brand_profiles.persona (jsonb object): the ideal customer. */
export type BrandPersona = {
  name: string;
  description: string;
  pains: string[];
  desires: string[];
};

export type BrandProfile = {
  toneOfVoice: string | null;
  audience: string | null;
  persona: BrandPersona;
  differentials: string[];
  forbiddenWords: string[];
  context: string | null;
  objectives: string[];
  colors: BrandColor[];
  logoUrl: string | null;
};

/** Validated input for a Brand Brain save (same shape as the stored profile). */
export type BrandProfileInput = BrandProfile;

export type Service = Pick<ServiceRow, 'id' | 'name' | 'description' | 'price' | 'active'>;
export type ServiceInput = Pick<ServiceRow, 'name' | 'description' | 'price' | 'active'>;

/** Common objectives offered as shortcuts in the UI. Objectives are free text: this is not a closed list. */
export const OBJECTIVE_SUGGESTIONS = [
  'Geração de leads',
  'Vendas',
  'Autoridade',
  'Reconhecimento de marca',
  'Relacionamento',
  'Retenção',
] as const;
