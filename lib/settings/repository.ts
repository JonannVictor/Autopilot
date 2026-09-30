// organization_settings data access. Framework-agnostic: receives a Supabase
// client running as the signed-in user. Members read; only owners/admins write
// (RLS of migration 0004); the frequency shape is checked by migration 0014.

import type { SupabaseClient } from '@supabase/supabase-js';
import { RecordNotWritableError } from '@/lib/brand/repository';
import type { Database } from '@/types/database';
import { DEFAULT_POSTING_FREQUENCY, parsePostingFrequency, type PostingFrequency } from './frequency';

type Client = SupabaseClient<Database>;

export type OrganizationSettings = {
  postingFrequency: PostingFrequency;
  /** null while the row does not exist (defaults shown). */
  updatedAt: string | null;
};

export async function getOrganizationSettings(client: Client, organizationId: string): Promise<OrganizationSettings> {
  const { data, error } = await client
    .from('organization_settings')
    .select('posting_frequency, updated_at')
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { postingFrequency: { ...DEFAULT_POSTING_FREQUENCY }, updatedAt: null };
  return { postingFrequency: parsePostingFrequency(data.posting_frequency), updatedAt: data.updated_at };
}

/**
 * Saves the weekly frequency. create_organization() always creates the row;
 * older organizations get it here. Not an upsert: ON CONFLICT DO UPDATE would
 * also need UPDATE on organization_id, which the API roles do not have.
 */
export async function updatePostingFrequency(
  client: Client,
  organizationId: string,
  frequency: PostingFrequency,
): Promise<OrganizationSettings> {
  const updated = await client
    .from('organization_settings')
    .update({ posting_frequency: frequency })
    .eq('organization_id', organizationId)
    .select('posting_frequency, updated_at')
    .maybeSingle();
  if (updated.error) throw updated.error;
  let row = updated.data;

  if (!row) {
    const inserted = await client
      .from('organization_settings')
      .insert({ organization_id: organizationId, posting_frequency: frequency })
      .select('posting_frequency, updated_at')
      .maybeSingle();
    // 42501: RLS refused (not owner/admin); 23505: the row exists but was invisible/unwritable.
    if (inserted.error && inserted.error.code !== '42501' && inserted.error.code !== '23505') throw inserted.error;
    row = inserted.data;
  }
  if (!row) throw new RecordNotWritableError('organization_settings');
  return { postingFrequency: parsePostingFrequency(row.posting_frequency), updatedAt: row.updated_at };
}
