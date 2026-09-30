// Content data access (content_items). Framework-agnostic like the strategy
// repository: receives a Supabase client running as the signed-in user.
// Tenant isolation and permissions (every member works on drafts; approval is
// owner/admin) are enforced by RLS (0007); "new content starts as a draft" and
// "users never publish" by the lifecycle trigger (0015). Every query is also
// scoped to the organization resolved on the server, and every write here
// only touches drafts.

import type { SupabaseClient } from '@supabase/supabase-js';
import { RecordNotWritableError } from '@/lib/brand/repository';
import type { ContentStatus, ContentType } from '@/types/domain';
import type { Database, Json, Tables } from '@/types/database';
import { CONTENT_OBJECTIVES, HISTORY_LIMITS, type ContentObjective } from './constants';
import { contentHash } from './dedupe';
import type { WrittenContent, WrittenDraft } from './engine';
import type { ContentDraftEdit, ContentGeneration, ContentHistoryEntry, ContentItem } from './types';

type Client = SupabaseClient<Database>;
export type ContentItemRow = Tables<'content_items'>;

const COLUMNS =
  'id, organization_id, strategy_id, type, pillar, topic, objective, service_id, concept, title, caption, script, cta, visual_brief, status, planned_date, content_hash, generation_meta, created_at, updated_at';

type SelectedRow = Pick<
  ContentItemRow,
  | 'id'
  | 'organization_id'
  | 'strategy_id'
  | 'type'
  | 'pillar'
  | 'topic'
  | 'objective'
  | 'service_id'
  | 'concept'
  | 'title'
  | 'caption'
  | 'script'
  | 'cta'
  | 'visual_brief'
  | 'status'
  | 'planned_date'
  | 'content_hash'
  | 'generation_meta'
  | 'created_at'
  | 'updated_at'
>;

// -----------------------------------------------------------------------------
// Row ↔ domain (tolerant: jsonb written by older code or by hand never crashes a page)
// -----------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown) => (typeof value === 'string' ? value : null);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

function parseGeneration(value: Json): ContentGeneration | null {
  if (!isRecord(value) || value.source !== 'ai') return null;
  return {
    source: 'ai',
    task: text(value.task),
    provider: text(value.provider),
    model: text(value.model),
    generatedAt: text(value.generatedAt),
    batchId: text(value.batchId),
    slot: typeof value.slot === 'number' ? value.slot : 0,
    suggestedTopic: textOrNull(value.suggestedTopic),
    warnings: strings(value.warnings),
    editedAt: textOrNull(value.editedAt),
    regeneratedAt: textOrNull(value.regeneratedAt),
  };
}

function objective(value: string | null): ContentObjective | null {
  return CONTENT_OBJECTIVES.find((candidate) => candidate === value) ?? null;
}

export function toContentItem(row: SelectedRow): ContentItem {
  return {
    id: row.id,
    strategyId: row.strategy_id,
    format: row.type as ContentType,
    pillar: row.pillar,
    topic: row.topic,
    objective: objective(row.objective),
    serviceId: row.service_id,
    concept: row.concept,
    title: row.title,
    caption: row.caption,
    script: row.script,
    cta: row.cta,
    visualBrief: row.visual_brief,
    status: row.status as ContentStatus,
    plannedDate: row.planned_date,
    generation: parseGeneration(row.generation_meta),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toHistoryEntry(row: SelectedRow): ContentHistoryEntry {
  const meta = isRecord(row.generation_meta) ? row.generation_meta : {};
  return {
    id: row.id,
    format: row.type as ContentType,
    pillar: row.pillar,
    topic: row.topic,
    title: row.title,
    status: row.status as ContentStatus,
    plannedDate: row.planned_date,
    strategyId: row.strategy_id,
    serviceId: row.service_id,
    suggestedTopic: textOrNull(meta.suggestedTopic),
    contentHash: row.content_hash,
  };
}

function generationMeta(draft: WrittenDraft, { generatedAt, batchId }: { generatedAt: string; batchId: string }, regeneratedAt: string | null = null) {
  return {
    source: 'ai',
    task: 'content_planning',
    provider: draft.provider,
    model: draft.model,
    generatedAt,
    batchId,
    slot: draft.slot,
    suggestedTopic: draft.suggestedTopic,
    warnings: draft.warnings,
    editedAt: null,
    regeneratedAt,
  } satisfies ContentGeneration;
}

/** The written content of a draft → columns (format, pillar and day come from the slot). */
function draftColumns(draft: WrittenDraft) {
  return {
    type: draft.format,
    pillar: draft.pillar,
    planned_date: draft.plannedDate,
    topic: draft.topic,
    objective: draft.objective,
    service_id: draft.serviceId,
    concept: draft.concept,
    title: draft.title,
    caption: draft.caption,
    script: draft.script,
    cta: draft.cta,
    visual_brief: draft.visualBrief,
    content_hash: draft.contentHash,
  } satisfies Database['public']['Tables']['content_items']['Update'];
}

// -----------------------------------------------------------------------------
// Reads
// -----------------------------------------------------------------------------

/** The organization's content for /content: by planned day, then creation. */
export async function listContentItems(client: Client, organizationId: string, { limit = 200 } = {}): Promise<ContentItem[]> {
  const { data, error } = await client
    .from('content_items')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .order('planned_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map(toContentItem);
}

export async function getContentItem(client: Client, organizationId: string, contentId: string): Promise<ContentItem | null> {
  const { data, error } = await client.from('content_items').select(COLUMNS).eq('id', contentId).eq('organization_id', organizationId).maybeSingle();
  if (error) throw error;
  return data ? toContentItem(data) : null;
}

/**
 * What the engine knows about content already produced: the newest items of
 * the organization (any strategy, any status) plus every item of the given
 * strategy's cycle (needed to balance pillars and find the next week).
 */
export async function loadContentHistory(
  client: Client,
  organizationId: string,
  { strategyId = null, limit = HISTORY_LIMITS.dedupe }: { strategyId?: string | null; limit?: number } = {},
): Promise<ContentHistoryEntry[]> {
  const [recent, cycle] = await Promise.all([
    client.from('content_items').select(COLUMNS).eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(limit),
    strategyId
      ? client.from('content_items').select(COLUMNS).eq('organization_id', organizationId).eq('strategy_id', strategyId).limit(1000)
      : Promise.resolve({ data: [] as SelectedRow[], error: null }),
  ]);
  if (recent.error) throw recent.error;
  if (cycle.error) throw cycle.error;

  const seen = new Set<string>();
  const entries: ContentHistoryEntry[] = [];
  for (const row of [...(recent.data ?? []), ...(cycle.data ?? [])]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    entries.push(toHistoryEntry(row));
  }
  return entries;
}

// -----------------------------------------------------------------------------
// Writes (drafts only)
// -----------------------------------------------------------------------------

/** Saves generated content as drafts of the organization, linked to the strategy it followed. */
export async function insertContentDrafts(
  client: Client,
  organizationId: string,
  strategyId: string,
  written: Pick<WrittenContent, 'drafts' | 'generatedAt' | 'batchId'>,
): Promise<ContentItem[]> {
  if (written.drafts.length === 0) return [];
  const { data, error } = await client
    .from('content_items')
    .insert(
      written.drafts.map((draft) => ({
        organization_id: organizationId,
        strategy_id: strategyId,
        platform: 'instagram',
        status: 'draft',
        ...draftColumns(draft),
        generation_meta: generationMeta(draft, written),
      })),
    )
    .select(COLUMNS);
  if (error) throw error;
  return (data ?? []).map(toContentItem);
}

async function updateDraftRow(
  client: Client,
  organizationId: string,
  contentId: string,
  values: Database['public']['Tables']['content_items']['Update'],
): Promise<ContentItem> {
  const { data, error } = await client
    .from('content_items')
    .update(values)
    .eq('id', contentId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .select(COLUMNS)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('content');
  return toContentItem(data);
}

async function currentMeta(client: Client, organizationId: string, contentId: string): Promise<Record<string, unknown>> {
  const { data, error } = await client
    .from('content_items')
    .select('generation_meta')
    .eq('id', contentId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('content');
  return isRecord(data.generation_meta) ? data.generation_meta : {};
}

/** Saves the user's edits to a draft (the format never changes here). */
export async function updateContentDraft(
  client: Client,
  organizationId: string,
  contentId: string,
  edit: ContentDraftEdit,
  { format, now = () => new Date() }: { format: string; now?: () => Date },
): Promise<ContentItem> {
  const meta = await currentMeta(client, organizationId, contentId);
  return updateDraftRow(client, organizationId, contentId, {
    title: edit.title,
    topic: edit.topic,
    concept: edit.concept,
    objective: edit.objective,
    pillar: edit.pillar,
    service_id: edit.serviceId,
    planned_date: edit.plannedDate,
    caption: edit.caption,
    script: edit.script,
    cta: edit.cta,
    visual_brief: edit.visualBrief,
    content_hash: contentHash({ format, title: edit.title, topic: edit.topic }),
    generation_meta: { ...(meta as Record<string, Json>), editedAt: now().toISOString() },
  });
}

/** Replaces a draft's content with a regenerated version (same slot, same batch). */
export async function replaceContentDraft(
  client: Client,
  organizationId: string,
  contentId: string,
  draft: WrittenDraft,
  { generatedAt }: { generatedAt: string },
): Promise<ContentItem> {
  const meta = await currentMeta(client, organizationId, contentId);
  const batchId = typeof meta.batchId === 'string' ? meta.batchId : '';
  const slot = typeof meta.slot === 'number' ? meta.slot : draft.slot;
  const firstGeneratedAt = typeof meta.generatedAt === 'string' ? meta.generatedAt : generatedAt;
  return updateDraftRow(client, organizationId, contentId, {
    ...draftColumns(draft),
    generation_meta: generationMeta({ ...draft, slot }, { generatedAt: firstGeneratedAt, batchId }, generatedAt),
  });
}

/** Deletes a draft (content that left the draft state is never deleted here). */
export async function deleteContentDraft(client: Client, organizationId: string, contentId: string): Promise<void> {
  const { data, error } = await client
    .from('content_items')
    .delete()
    .eq('id', contentId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new RecordNotWritableError('content');
}
