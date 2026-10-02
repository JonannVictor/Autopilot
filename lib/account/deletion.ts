// Account deletion rules.
//
// Rule: an organization can never be left without an owner. A user who is the
// only owner of an organization must transfer ownership or delete that
// organization before the account can be deleted. The database enforces the
// same rule (trigger on auth.users, migration 0009); this layer exists to fail
// early with a clear message listing what the user has to resolve.
//
// The delete-account flow in /settings (deleteAccount below) resolves it by
// deleting, as the user, every organization they solely own (with everything
// in it, including its creative files in Storage), then the auth user. Memberships in other organizations go away with
// the profile (cascade); created_by/approved_by references become null.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';
import { removeOrganizationCreativeFiles } from '@/lib/creative/storage';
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
 * all this needs. One read: the user's owner memberships, each with every
 * owner of that organization.
 */
export async function getSoleOwnedOrganizations(
  client: Client,
  userId: string,
): Promise<Pick<Organization, 'id' | 'name'>[]> {
  const { data, error } = await client
    .from('organization_members')
    .select('organization:organizations(id, name, owners:organization_members(user_id))')
    .eq('user_id', userId)
    .eq('role', 'owner')
    .eq('organization.owners.role', 'owner');
  if (error) throw error;

  return (data ?? []).flatMap(({ organization }) =>
    organization && organization.owners.every((owner) => owner.user_id === userId)
      ? [{ id: organization.id, name: organization.name }]
      : [],
  );
}

/** Throws SoleOwnerError if deleting the account would leave an organization without an owner. */
export async function assertAccountCanBeDeleted(client: Client, userId: string): Promise<void> {
  const blocking = await getSoleOwnedOrganizations(client, userId);
  if (blocking.length > 0) throw new SoleOwnerError(blocking);
}

/**
 * Permanently deletes the account of `userId`:
 * 1. as the user (RLS: only owners delete an organization), every organization
 *    they solely own, which cascades to all of its rows; then, with the admin
 *    client, its creative files (Storage objects do not cascade);
 * 2. checks nothing is left (assertAccountCanBeDeleted);
 * 3. with the admin client, the auth user (sessions and profile go with it).
 *
 * Not atomic: if step 3 fails the organizations are already gone, and running
 * it again finishes the job. Callers must verify the user's identity first.
 */
export async function deleteAccount(client: Client, admin: Client, userId: string): Promise<void> {
  for (const organization of await getSoleOwnedOrganizations(client, userId)) {
    const { data, error } = await client.from('organizations').delete().eq('id', organization.id).select('id');
    if (error) throw error;
    // RLS filters instead of failing: no row back means it was not deleted.
    if (!data?.length) throw new Error(`organization ${organization.id} was not deleted`);
    await removeOrganizationCreativeFiles(admin, organization.id);
  }

  await assertAccountCanBeDeleted(client, userId);

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) throw error;
}
