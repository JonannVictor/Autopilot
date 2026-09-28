// Brand Context: the structured, typed view of an organization that the AI
// modules will consume (Brand Context → Strategy Engine → Content Engine).
// This module only assembles data; it never calls a model.
//
// buildBrandContext() is pure. loadBrandContext() reads through a client that
// runs as the signed-in user, so RLS guarantees it only ever returns an
// organization the user belongs to. The request-scoped entry point for pages
// and actions is getBrandContext() in lib/brand/server.ts.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { BrandContext, BrandContextGap } from '@/lib/ai/types';
import type { Organization } from '@/lib/organization/repository';
import type { AutonomyLevel } from '@/types/domain';
import type { Database, Json } from '@/types/database';
import { getBrandProfile, listServices, toBrandProfile } from './repository';
import type { BrandProfile, OrganizationSettingsRow, Service } from './types';

type Client = SupabaseClient<Database>;

export type BrandContextSource = {
  organization: Pick<Organization, 'id' | 'name' | 'segment' | 'city' | 'description'>;
  profile: BrandProfile;
  services: Service[];
  settings: Pick<OrganizationSettingsRow, 'autonomy_level' | 'posting_frequency'> | null;
};

/** Same defaults as organization_settings (migration 0004). */
const DEFAULT_FREQUENCY = { posts: 3, stories: 4, reels: 1 };

const COMPLETENESS_CHECKS: BrandContextGap[] = [
  'description',
  'audience',
  'toneOfVoice',
  'persona',
  'objectives',
  'differentials',
  'services',
  'colors',
  'logo',
  'context',
];

function frequency(value: Json | undefined): BrandContext['settings']['postingFrequency'] {
  const source = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
  const read = (key: keyof typeof DEFAULT_FREQUENCY) => {
    const n = source[key];
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_FREQUENCY[key];
  };
  return { posts: read('posts'), stories: read('stories'), reels: read('reels') };
}

function autonomy(value: string | undefined): AutonomyLevel {
  return value === 'autonomous' ? 'autonomous' : 'assisted';
}

export function buildBrandContext({ organization, profile, services, settings }: BrandContextSource): BrandContext {
  const persona = profile.persona;
  const hasPersona = Boolean(persona.name || persona.description || persona.pains.length || persona.desires.length);

  const context: Omit<BrandContext, 'completeness'> = {
    organization: {
      id: organization.id,
      name: organization.name,
      segment: organization.segment || null,
      city: organization.city || null,
      description: organization.description || null,
    },
    brand: {
      toneOfVoice: profile.toneOfVoice,
      audience: profile.audience,
      persona: hasPersona ? persona : null,
      objectives: profile.objectives,
      differentials: profile.differentials,
      forbiddenWords: profile.forbiddenWords,
      context: profile.context,
      visualIdentity: { colors: profile.colors, logoUrl: profile.logoUrl },
    },
    services: services
      .filter((service) => service.active)
      .map(({ id, name, description, price }) => ({ id, name, description, price })),
    settings: {
      autonomyLevel: autonomy(settings?.autonomy_level),
      postingFrequency: frequency(settings?.posting_frequency),
    },
  };

  const filled: Record<BrandContextGap, boolean> = {
    description: Boolean(context.organization.description),
    audience: Boolean(context.brand.audience),
    toneOfVoice: Boolean(context.brand.toneOfVoice),
    persona: hasPersona,
    objectives: context.brand.objectives.length > 0,
    differentials: context.brand.differentials.length > 0,
    services: context.services.length > 0,
    colors: context.brand.visualIdentity.colors.length > 0,
    logo: Boolean(context.brand.visualIdentity.logoUrl),
    context: Boolean(context.brand.context),
  };
  const missing = COMPLETENESS_CHECKS.filter((check) => !filled[check]);
  const score = Math.round(((COMPLETENESS_CHECKS.length - missing.length) / COMPLETENESS_CHECKS.length) * 100);

  return { ...context, completeness: { score, missing } };
}

/**
 * Reads everything the Brand Context needs for one organization. Returns null
 * when the organization is not visible to the user (not a member: RLS).
 */
export async function loadBrandContext(client: Client, organizationId: string): Promise<BrandContext | null> {
  const [organization, profile, services, settings] = await Promise.all([
    client.from('organizations').select('id, name, segment, city, description').eq('id', organizationId).maybeSingle(),
    getBrandProfile(client, organizationId),
    listServices(client, organizationId, { activeOnly: true }),
    client
      .from('organization_settings')
      .select('autonomy_level, posting_frequency')
      .eq('organization_id', organizationId)
      .maybeSingle(),
  ]);
  if (organization.error) throw organization.error;
  if (settings.error) throw settings.error;
  if (!organization.data) return null;

  return buildBrandContext({
    organization: organization.data,
    profile: toBrandProfile(profile),
    services,
    settings: settings.data,
  });
}

export const GAP_LABELS: Record<BrandContextGap, string> = {
  description: 'Descrição da empresa',
  audience: 'Público-alvo',
  toneOfVoice: 'Tom de voz',
  persona: 'Persona',
  objectives: 'Objetivos',
  differentials: 'Diferenciais',
  services: 'Serviços ativos',
  colors: 'Cores',
  logo: 'Logo',
  context: 'Contexto da marca',
};
