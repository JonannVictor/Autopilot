// Persistence of AI generation records in ai_generations. Only the backend
// writes there (service_role); users can read their organization's rows
// through RLS but can never insert, change or delete them (migration 0011).

import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import type { Database } from '@/types/database';
import { combineRecorders, logGenerationRecorder, toGenerationRow, type GenerationRecorder } from './generations';

export function createDatabaseGenerationRecorder(admin: SupabaseClient<Database>): GenerationRecorder {
  return {
    async record(entry) {
      const { error } = await admin.from('ai_generations').insert(toGenerationRow(entry));
      if (error) throw error;
    },
  };
}

let warned = false;

/**
 * The recorder the app uses: a structured log line always, plus the
 * ai_generations row when SUPABASE_SECRET_KEY is configured.
 */
export function getGenerationRecorder(): GenerationRecorder {
  const admin = createAdminClient();
  if (!admin) {
    if (!warned) {
      warned = true;
      console.warn('[ai] SUPABASE_SECRET_KEY not set: AI generations are only logged, not stored in ai_generations.');
    }
    return logGenerationRecorder;
  }
  return combineRecorders(logGenerationRecorder, createDatabaseGenerationRecorder(admin));
}
