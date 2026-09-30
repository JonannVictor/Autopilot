// Everything the Content Engine reads for one organization, through a client
// running as the signed-in user (RLS): Brand Context (with the configured
// weekly frequency), active strategy, content history and the names of
// inactive services. Framework-agnostic: the routes and the tests use it.

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadBrandContext } from '@/lib/brand/context';
import { listServices } from '@/lib/brand/repository';
import { getActiveStrategy } from '@/lib/strategy/repository';
import type { Database } from '@/types/database';
import type { ContentInputs } from './engine';
import { loadContentHistory } from './repository';

type Client = SupabaseClient<Database>;

export type LoadedContentInputs =
  | ({ ok: true } & ContentInputs)
  | { ok: false; reason: 'no_organization' }
  | { ok: false; reason: 'no_strategy'; context: ContentInputs['context'] };

export async function loadContentInputs(client: Client, organizationId: string): Promise<LoadedContentInputs> {
  const [context, strategy, services] = await Promise.all([
    loadBrandContext(client, organizationId),
    getActiveStrategy(client, organizationId),
    listServices(client, organizationId),
  ]);
  if (!context) return { ok: false, reason: 'no_organization' };
  if (!strategy) return { ok: false, reason: 'no_strategy', context };

  const history = await loadContentHistory(client, organizationId, { strategyId: strategy.id });
  const inactiveServices = services.filter((service) => !service.active).map((service) => service.name);
  return { ok: true, context, strategy, history, inactiveServices };
}
