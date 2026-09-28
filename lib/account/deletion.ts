// Account deletion rules. There is no delete-account screen yet; any future
// flow (UI, API, admin job) must go through assertAccountCanBeDeleted() first.
//
// Rule: an organization can never be left without an owner. A user who is the
// only owner of an organization must transfer ownership or delete that
// organization before the account can be deleted. The database enforces the
// same rule (trigger on auth.users, migration 0009); this layer exists to fail
// early with a clear message listing what the user has to resolve.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';
import type { Organization } from '@/lib/organization/repository';

type Client = SupabaseClient<Database>;

export class SoleOwnerError extends Error {
  constructor(readonly organizations: Pick<Organization, 'id' | 'name'>[]) {
    super('sole_owner_cannot_be_deleted');
    this.name = 'SoleOwnerError';
  }
}

/**
 * Organizations where `userId` is the only owner. Runs as the signed-in user:
 * RLS lets members see every membership of their own organizations, which is
 * all this needs.
 */
export async function getSoleOwnedOrganizations(
  client: Client,
  userId: string,
): Promise<Pick<Organization, 'id' | 'name'>[]> {
  const { data: owned, error } = await client
    .from('organization_members')
    .select('organization:organizations(id, name)')
    .eq('user_id', userId)
    .eq('role', 'owner');
  if (error) throw error;

  const organizations = (owned ?? []).flatMap((row) => (row.organization ? [row.organization] : []));
  if (organizations.length === 0) return [];

  const { data: owners, error: ownersError } = await client
    .from('organization_members')
    .select('organization_id, user_id')
    .in('organization_id', organizations.map((o) => o.id))
    .eq('role', 'owner');
  if (ownersError) throw ownersError;

  return organizations.filter(
    (org) => !(owners ?? []).some((o) => o.organization_id === org.id && o.user_id !== userId),
  );
}

/** Throws SoleOwnerError if deleting the account would leave an organization without an owner. */
export async function assertAccountCanBeDeleted(client: Client, userId: string): Promise<void> {
  const blocking = await getSoleOwnedOrganizations(client, userId);
  if (blocking.length > 0) throw new SoleOwnerError(blocking);
}
