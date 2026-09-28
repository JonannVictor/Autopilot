// Organization data access. Framework-agnostic: receives a Supabase client
// instead of creating one, so the same functions serve Server Components,
// Server Actions, Route Handlers, tests and a future API for the mobile app.
// Tenant isolation is enforced by RLS in the database, not here: every query
// runs as the signed-in user and only ever sees that user's organizations.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Tables } from '@/types/database';
import type { OrgRole } from '@/types/domain';

type Client = SupabaseClient<Database>;

export type Organization = Tables<'organizations'>;
export type OrganizationMembership = { organization: Organization; role: OrgRole };
export type CurrentOrganization = OrganizationMembership & { memberships: OrganizationMembership[] };

export type CreateOrganizationInput = {
  name: string;
  segment?: string | null;
  city?: string | null;
  description?: string | null;
};

/** The user already owns an organization (initial rule: one per user, until billing exists). */
export class OrganizationLimitError extends Error {
  constructor() {
    super('organization_limit_reached');
    this.name = 'OrganizationLimitError';
  }
}

const ORG_ROLES: readonly string[] = ['owner', 'admin', 'member'] satisfies OrgRole[];

function isOrgRole(value: string): value is OrgRole {
  return ORG_ROLES.includes(value);
}

/** Organizations the user belongs to, oldest membership first (RLS returns only their own). */
export async function listMyOrganizations(client: Client, userId: string): Promise<OrganizationMembership[]> {
  const { data, error } = await client
    .from('organization_members')
    .select('role, created_at, organization:organizations(*)')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });

  if (error) throw error;

  return (data ?? []).flatMap((row) =>
    row.organization && isOrgRole(row.role) ? [{ organization: row.organization, role: row.role }] : [],
  );
}

/**
 * Picks the current organization among the user's own memberships.
 * `preferredOrganizationId` (e.g. from a cookie) is only a preference: it is
 * honored if, and only if, the user is a member of that organization.
 */
export function pickCurrentMembership(
  memberships: OrganizationMembership[],
  preferredOrganizationId?: string | null,
): OrganizationMembership | null {
  if (memberships.length === 0) return null;
  const preferred = preferredOrganizationId
    ? memberships.find((m) => m.organization.id === preferredOrganizationId)
    : undefined;
  return preferred ?? memberships[0];
}

export async function resolveCurrentOrganization(
  client: Client,
  userId: string,
  preferredOrganizationId?: string | null,
): Promise<CurrentOrganization | null> {
  const memberships = await listMyOrganizations(client, userId);
  const current = pickCurrentMembership(memberships, preferredOrganizationId);
  return current ? { ...current, memberships } : null;
}

/**
 * Creates an organization through the create_organization RPC, which makes the
 * caller its owner and creates the default brand profile and settings.
 * The slug is derived from the name; on a collision a short suffix is added.
 */
export async function createOrganization(client: Client, input: CreateOrganizationInput): Promise<Organization> {
  const base = slugify(input.name);

  for (let attempt = 0; attempt < 4; attempt++) {
    const slug = attempt === 0 && base.length >= 2 ? base : withSuffix(base || 'org');
    const { data, error } = await client.rpc('create_organization', {
      p_name: input.name,
      p_slug: slug,
      // Omitted keys fall back to the SQL defaults (null).
      p_segment: input.segment ?? undefined,
      p_city: input.city ?? undefined,
      p_description: input.description ?? undefined,
    });

    if (!error) return data;
    if (error.message === 'organization_limit_reached') throw new OrganizationLimitError();
    if (error.code === '23505' && error.message.includes('organizations_slug_key')) continue;
    throw error;
  }

  throw new Error('Could not generate a unique slug for the organization.');
}

/** Normalizes a company name into a slug accepted by the organizations.slug check. */
export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
}

function withSuffix(base: string): string {
  const suffix = crypto.randomUUID().slice(0, 6);
  return `${base.slice(0, 64 - suffix.length - 1).replace(/-+$/g, '')}-${suffix}`;
}
