import 'server-only';
import { cache } from 'react';
import type { BrandContext } from '@/lib/ai/types';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { createClient } from '@/lib/supabase/server';
import { loadBrandContext } from './context';

/**
 * Brand Context of the current organization, resolved server-side:
 * verified user → membership (RLS) → organization → Brand Brain.
 * Never takes an organization id from the caller. Memoized per request.
 */
export const getBrandContext = cache(async (): Promise<BrandContext> => {
  const { organization } = await requireCurrentOrganization();
  const context = await loadBrandContext(await createClient(), organization.id);
  // The membership was just resolved through the same RLS: a null here means
  // the organization vanished mid-request.
  if (!context) throw new Error('Current organization is not readable.');
  return context;
});
