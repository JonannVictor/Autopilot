import 'server-only';
import { cache } from 'react';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { createClient } from '@/lib/supabase/server';
import { getActiveStrategy } from './repository';
import type { ContentStrategy } from './types';

/**
 * Active strategy of the current organization (null when none was activated
 * yet), resolved server-side like getBrandContext(). What the Content Engine
 * follows. Memoized per request.
 */
export const getCurrentStrategy = cache(async (): Promise<ContentStrategy | null> => {
  const { organization } = await requireCurrentOrganization();
  return getActiveStrategy(await createClient(), organization.id);
});
