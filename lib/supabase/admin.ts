import 'server-only';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';
import { getSupabaseEnv } from './env';

/**
 * Supabase client with the secret (service_role) key: bypasses RLS. Server only
 * (`server-only` makes a client-side import fail the build), and only for
 * backend infrastructure writes that users must not be able to make themselves
 * — today, the ai_generations cost records, the Creative Engine's versions
 * (content_creatives: status, file paths, provider, cost) and files (bucket
 * "creatives"), after the route checked the user, the organization and the
 * content as the user; the Publishing Engine's accounts, encrypted tokens and
 * publications (social_accounts, social_account_tokens, publications), after
 * the owner/admin check; and deleting the auth user at the end of the
 * delete-account flow (lib/account/deletion.ts). Never for user-facing reads or
 * Brand Brain writes: those run as the user, under RLS.
 *
 * Returns null when SUPABASE_SECRET_KEY is not configured.
 */
export function createAdminClient() {
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!secretKey) return null;
  return createClient<Database>(getSupabaseEnv().url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
