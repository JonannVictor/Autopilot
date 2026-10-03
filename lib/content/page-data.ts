// Everything /content reads, in one wave of parallel queries (after the
// session and the membership): what the page plans the next batch with
// (Brand Context, active strategy and its cycle), the content with its
// approvers, a summary of each piece's history, each piece's creatives (with
// one batch of signed URLs), the Instagram connection and each piece's
// publication and, when one piece is opened from the URL (?item=), that
// piece's full history.
//
// Same answers as loadContentInputs() + listContentItems() +
// listContentVersions() + the history reads the page used to make, with fewer
// round trips: the organization comes from the membership already read (RLS),
// services are read once, the cycle comes from the content list itself, and
// the history of each piece is only read when someone opens it.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { BrandContext } from '@/lib/ai/types';
import { buildBrandContext } from '@/lib/brand/context';
import { getBrandProfile, listServices, toBrandProfile } from '@/lib/brand/repository';
import type { Service } from '@/lib/brand/types';
import { listCreativesByContent } from '@/lib/creative/repository';
import { buildCreativeViews, type ContentCreatives } from '@/lib/creative/view';
import type { Organization } from '@/lib/organization/repository';
import { getSocialAccount, listPublicationsByContent } from '@/lib/publishing/repository';
import type { PublicationView, SocialAccountView } from '@/lib/publishing/types';
import { publicationView, socialAccountView } from '@/lib/publishing/validation';
import { resolveTimeZone } from '@/lib/scheduler/validation';
import { getActiveStrategy } from '@/lib/strategy/repository';
import type { ContentStrategy } from '@/lib/strategy/types';
import type { Database } from '@/types/database';
import { cycleItems } from './engine';
import {
  listContentForReview,
  loadContentHistory,
  loadContentItemHistory,
  summarizeContentVersions,
  type ContentItemHistory,
  type ContentVersionSummary,
} from './repository';
import type { ContentHistoryEntry, ContentItem } from './types';

type Client = SupabaseClient<Database>;

export type ContentPageData = {
  context: BrandContext;
  strategy: ContentStrategy | null;
  /** The active strategy's cycle so far (cycleItems()); empty without one. */
  cycle: ContentHistoryEntry[];
  items: ContentItem[];
  /** Display names of the approvers, by user id. */
  approvers: Record<string, string>;
  /** Every service of the organization (active and inactive). */
  services: Service[];
  /** History size and manual changes per content id. */
  versions: Map<string, ContentVersionSummary>;
  /** Full history of the piece opened from the URL. */
  focus: ContentItemHistory | null;
  /** Creative versions and "ready to publish" per content id. */
  creatives: Map<string, ContentCreatives>;
  /** The organization's Instagram connection (status only). */
  socialAccount: SocialAccountView;
  /** The live publication of each content, by content id. */
  publications: Map<string, PublicationView>;
  /** The organization's IANA time zone (schedules are shown and typed in it). */
  timeZone: string;
};

export async function loadContentPage(
  client: Client,
  organization: Organization,
  { focusId = null }: { focusId?: string | null } = {},
): Promise<ContentPageData> {
  const organizationId = organization.id;
  const [profile, services, settings, strategy, list, versions, focus, creativeRows, account, publicationRows] = await Promise.all([
    getBrandProfile(client, organizationId),
    listServices(client, organizationId),
    // Same read as loadBrandContext().
    client.from('organization_settings').select('autonomy_level, posting_frequency, timezone').eq('organization_id', organizationId).maybeSingle(),
    getActiveStrategy(client, organizationId),
    listContentForReview(client, organizationId),
    summarizeContentVersions(client, organizationId),
    focusId ? loadContentItemHistory(client, organizationId, focusId) : null,
    listCreativesByContent(client, organizationId),
    getSocialAccount(client, organizationId, 'instagram'),
    listPublicationsByContent(client, organizationId),
  ]);
  if (settings.error) throw settings.error;

  // buildBrandContext() keeps the active services only, like loadBrandContext().
  const context = buildBrandContext({ organization, profile: toBrandProfile(profile), services, settings: settings.data });

  // Second wave, in parallel: signed URLs of the creatives and, only when the list was cut by its limit, the cycle.
  const [history, creatives] = await Promise.all([
    strategy ? (list.history ?? loadContentHistory(client, organizationId, { strategyId: strategy.id })) : null,
    buildCreativeViews(client, list.items, creativeRows, context.brand.visualIdentity.logoUrl),
  ]);
  const cycle: ContentHistoryEntry[] = strategy && history ? cycleItems(history, strategy.id) : [];

  const publications = new Map([...publicationRows].map(([contentId, publication]) => [contentId, publicationView(publication)]));

  return {
    context,
    strategy,
    cycle,
    items: list.items,
    approvers: list.approvers,
    services,
    versions,
    focus,
    creatives,
    socialAccount: socialAccountView(account),
    publications,
    timeZone: resolveTimeZone(settings.data?.timezone),
  };
}
