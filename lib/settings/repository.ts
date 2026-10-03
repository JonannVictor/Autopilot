// organization_settings data access. Framework-agnostic: receives a Supabase
// client running as the signed-in user. Members read; only owners/admins write
// (RLS of migration 0004); the frequency shape is checked by migration 0014.

import type { SupabaseClient } from '@supabase/supabase-js';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { DEFAULT_TIME_ZONE, resolveTimeZone } from '@/lib/scheduler/validation';
import type { Database } from '@/types/database';
import { DEFAULT_POSTING_FREQUENCY, parsePostingFrequency, type PostingFrequency } from './frequency';

type Client = SupabaseClient<Database>;

export type OrganizationSettings = {
  postingFrequency: PostingFrequency;
  /** IANA time zone: scheduled publications are shown and typed in it. */
  timeZone: string;
  /** null while the row does not exist (defaults shown). */
  updatedAt: string | null;
};

export async function getOrganizationSettings(client: Client, organizationId: string): Promise<OrganizationSettings> {
  const { data, error } = await client
    .from('organization_settings')
    .select('posting_frequency, timezone, updated_at')
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { postingFrequency: { ...DEFAULT_POSTING_FREQUENCY }, timeZone: DEFAULT_TIME_ZONE, updatedAt: null };
  return { postingFrequency: parsePostingFrequency(data.posting_frequency), timeZone: resolveTimeZone(data.timezone), updatedAt: data.updated_at };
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
    .select('posting_frequency, timezone, updated_at')
    .maybeSingle();
  if (updated.error) throw updated.error;
  let row = updated.data;

  if (!row) {
    const inserted = await client
      .from('organization_settings')
      .insert({ organization_id: organizationId, posting_frequency: frequency })
      .select('posting_frequency, timezone, updated_at')
      .maybeSingle();
    // 42501: RLS refused (not owner/admin); 23505: the row exists but was invisible/unwritable.
    if (inserted.error && inserted.error.code !== '42501' && inserted.error.code !== '23505') throw inserted.error;
    row = inserted.data;
  }
  if (!row) throw new RecordNotWritableError('organization_settings');
  return { postingFrequency: parsePostingFrequency(row.posting_frequency), timeZone: resolveTimeZone(row.timezone), updatedAt: row.updated_at };
}

/**
 * Saves the organization's time zone (owner/admin: RLS of 0004; the database
 * also checks the name, 0020). Same update-then-insert as the frequency.
 */
export async function updateTimeZone(client: Client, organizationId: string, timeZone: string): Promise<void> {
  const updated = await client.from('organization_settings').update({ timezone: timeZone }).eq('organization_id', organizationId).select('organization_id').maybeSingle();
  if (updated.error) throw updated.error;
  if (updated.data) return;
  const inserted = await client.from('organization_settings').insert({ organization_id: organizationId, timezone: timeZone }).select('organization_id').maybeSingle();
  if (inserted.error && inserted.error.code !== '42501' && inserted.error.code !== '23505') throw inserted.error;
  if (!inserted.data) throw new RecordNotWritableError('organization_settings');
}
