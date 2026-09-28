// Brand Brain data access (brand_profiles, services). Framework-agnostic like
// lib/organization/repository.ts: receives a Supabase client running as the
// signed-in user. Tenant isolation and write permissions (owner/admin) are
// enforced by RLS; every query is also scoped to the organization resolved on
// the server, never to an id sent by the browser.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '@/types/database';
import type {
  BrandColor,
  BrandPersona,
  BrandProfile,
  BrandProfileInput,
  BrandProfileRow,
  Service,
  ServiceInput,
} from './types';

type Client = SupabaseClient<Database>;

/**
 * The row does not exist for this organization, or RLS did not let the user
 * change it (RLS filters writes silently: zero rows instead of an error).
 */
export class RecordNotWritableError extends Error {
  constructor(what: string) {
    super(`${what}_not_writable`);
    this.name = 'RecordNotWritableError';
  }
}

const SERVICE_COLUMNS = 'id, name, description, price, active';

// -----------------------------------------------------------------------------
// Row ↔ domain
// -----------------------------------------------------------------------------

export const EMPTY_PERSONA: BrandPersona = { name: '', description: '', pains: [], desires: [] };

export const EMPTY_BRAND_PROFILE: BrandProfile = {
  toneOfVoice: null,
  audience: null,
  persona: EMPTY_PERSONA,
  differentials: [],
  forbiddenWords: [],
  context: null,
  objectives: [],
  colors: [],
  logoUrl: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** jsonb persona → domain. Tolerant: unknown keys are dropped, missing keys become empty. */
export function parsePersona(value: Json): BrandPersona {
  if (!isRecord(value)) return EMPTY_PERSONA;
  return {
    name: typeof value.name === 'string' ? value.name : '',
    description: typeof value.description === 'string' ? value.description : '',
    pains: stringList(value.pains),
    desires: stringList(value.desires),
  };
}

/** jsonb colors → domain. Entries without a hex are dropped. */
export function parseColors(value: Json): BrandColor[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    isRecord(item) && typeof item.hex === 'string'
      ? [{ hex: item.hex, name: typeof item.name === 'string' ? item.name : '' }]
      : [],
  );
}

export function toBrandProfile(row: BrandProfileRow | null): BrandProfile {
  if (!row) return EMPTY_BRAND_PROFILE;
  return {
    toneOfVoice: row.tone_of_voice,
    audience: row.audience,
    persona: parsePersona(row.persona),
    differentials: row.differentials,
    forbiddenWords: row.forbidden_words,
    context: row.brand_context,
    objectives: row.objectives,
    colors: parseColors(row.colors),
    logoUrl: row.logo_url,
  };
}

function toBrandProfileUpdate(input: BrandProfileInput) {
  return {
    tone_of_voice: input.toneOfVoice,
    audience: input.audience,
    persona: input.persona,
    differentials: input.differentials,
    forbidden_words: input.forbiddenWords,
    brand_context: input.context,
    objectives: input.objectives,
    colors: input.colors,
    logo_url: input.logoUrl,
  } satisfies Database['public']['Tables']['brand_profiles']['Update'];
}

// -----------------------------------------------------------------------------
// brand_profiles
// -----------------------------------------------------------------------------

export async function getBrandProfile(client: Client, organizationId: string): Promise<BrandProfileRow | null> {
  const { data, error } = await client
    .from('brand_profiles')
    .select('*')
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Returns the organization's brand profile, creating the empty one when it is
 * missing (create_organization() always creates it; this covers older rows).
 * Only owners/admins may create it: for other members this returns null and
 * the caller shows empty defaults.
 */
export async function ensureBrandProfile(client: Client, organizationId: string): Promise<BrandProfileRow | null> {
  const existing = await getBrandProfile(client, organizationId);
  if (existing) return existing;

  const { error } = await client
    .from('brand_profiles')
    .upsert({ organization_id: organizationId }, { onConflict: 'organization_id', ignoreDuplicates: true });
  if (error && error.code !== '42501') throw error;

  return getBrandProfile(client, organizationId);
}

export async function updateBrandProfile(
  client: Client,
  organizationId: string,
  input: BrandProfileInput,
): Promise<BrandProfileRow> {
  await ensureBrandProfile(client, organizationId);

  const { data, error } = await client
    .from('brand_profiles')
    .update(toBrandProfileUpdate(input))
    .eq('organization_id', organizationId)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('brand_profile');
  return data;
}

// -----------------------------------------------------------------------------
// services
// -----------------------------------------------------------------------------

export async function listServices(
  client: Client,
  organizationId: string,
  { activeOnly = false }: { activeOnly?: boolean } = {},
): Promise<Service[]> {
  let query = client.from('services').select(SERVICE_COLUMNS).eq('organization_id', organizationId);
  if (activeOnly) query = query.eq('active', true);

  const { data, error } = await query.order('created_at', { ascending: true }).order('id');
  if (error) throw error;
  return data ?? [];
}

export async function createService(client: Client, organizationId: string, input: ServiceInput): Promise<Service> {
  const { data, error } = await client
    .from('services')
    .insert({ ...input, organization_id: organizationId })
    .select(SERVICE_COLUMNS)
    .single();
  if (error) throw error;
  return data;
}

async function updateServiceColumns(
  client: Client,
  organizationId: string,
  serviceId: string,
  values: Partial<ServiceInput>,
): Promise<Service> {
  const { data, error } = await client
    .from('services')
    .update(values)
    .eq('id', serviceId)
    .eq('organization_id', organizationId)
    .select(SERVICE_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('service');
  return data;
}

export function updateService(client: Client, organizationId: string, serviceId: string, input: ServiceInput) {
  return updateServiceColumns(client, organizationId, serviceId, input);
}

export function setServiceActive(client: Client, organizationId: string, serviceId: string, active: boolean) {
  return updateServiceColumns(client, organizationId, serviceId, { active });
}

export async function deleteService(client: Client, organizationId: string, serviceId: string): Promise<void> {
  const { data, error } = await client
    .from('services')
    .delete()
    .eq('id', serviceId)
    .eq('organization_id', organizationId)
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new RecordNotWritableError('service');
}
