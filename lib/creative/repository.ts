// Creative data access (content_creatives, migration 0018). Framework-agnostic
// like the content repository. Two kinds of callers:
//  - the signed-in user (client with the session, RLS): reads, choosing the
//    current version, approving/reopening it. The database decides who may do
//    what (RLS + trigger private.enforce_creative_review); every query is also
//    scoped to the organization resolved on the server;
//  - the backend (service-role client, server-only): creating a version,
//    completing or failing it. Users have no grant on those columns, so a
//    "ready" version, its file paths, provider, model and cost can only come
//    from here — and only after the route checked the user, the organization
//    and the content with the user's own client.

import type { SupabaseClient } from '@supabase/supabase-js';
import { RecordNotWritableError } from '@/lib/brand/repository';
import type { Database, Json, Tables } from '@/types/database';
import type { ImageQuality } from '@/lib/ai/image/models';
import { CreativeError } from './errors';
import { isCreativePreset, type CreativePresetId } from './presets';
import { CREATIVE_STATUSES, type Creative, type CreativeBrief, type CreativeStatus } from './types';

type Client = SupabaseClient<Database>;
export type CreativeRow = Tables<'content_creatives'>;

const COLUMNS =
  'id, organization_id, content_id, version, status, is_current, preset, width, height, mime_type, storage_path, base_storage_path, byte_size, provider, model, quality, brief, brief_version, cost_usd, duration_ms, error_code, fallbacks, source_fingerprint, approved_by, approved_at, created_by, created_at, updated_at, completed_at';

/** After this long, a version still "generating" is dead (the function was stopped): it is failed with "timeout". */
export const GENERATION_STALE_MS = 8 * 60 * 1000;

type SelectedRow = Omit<CreativeRow, 'prompt'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stored brief, tolerant like the other jsonb readers (a malformed brief never crashes a page). */
function parseBrief(value: Json | null): CreativeBrief | null {
  if (!isRecord(value) || typeof value.visualConcept !== 'string' || !isRecord(value.textOverlay)) return null;
  return value as unknown as CreativeBrief;
}

export function toCreative(row: SelectedRow): Creative {
  return {
    id: row.id,
    organizationId: row.organization_id,
    contentId: row.content_id,
    version: row.version,
    status: (CREATIVE_STATUSES as readonly string[]).includes(row.status) ? (row.status as CreativeStatus) : 'failed',
    isCurrent: row.is_current,
    preset: isCreativePreset(row.preset) ? row.preset : 'feed_portrait',
    width: row.width,
    height: row.height,
    mimeType: row.mime_type,
    storagePath: row.storage_path,
    baseStoragePath: row.base_storage_path,
    byteSize: row.byte_size,
    provider: row.provider,
    model: row.model,
    quality: row.quality as ImageQuality | null,
    brief: parseBrief(row.brief),
    briefVersion: row.brief_version,
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
    durationMs: row.duration_ms,
    errorCode: row.error_code,
    fallbacks: row.fallbacks,
    sourceFingerprint: row.source_fingerprint,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/** A version still marked "generating" long after it started. */
export function isStaleGeneration(creative: Pick<Creative, 'status' | 'createdAt'>, now = Date.now()): boolean {
  return creative.status === 'generating' && now - new Date(creative.createdAt).getTime() > GENERATION_STALE_MS;
}

// -----------------------------------------------------------------------------
// Reads (as the user)
// -----------------------------------------------------------------------------

/** The organization's creatives, by content (oldest version first). */
export async function listCreativesByContent(client: Client, organizationId: string, { limit = 1000 } = {}): Promise<Map<string, Creative[]>> {
  const { data, error } = await client
    .from('content_creatives')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  const byContent = new Map<string, Creative[]>();
  for (const row of data ?? []) {
    const versions = byContent.get(row.content_id) ?? [];
    versions.push(toCreative(row));
    byContent.set(row.content_id, versions);
  }
  for (const versions of byContent.values()) versions.sort((a, b) => a.version - b.version);
  return byContent;
}

export async function listContentCreatives(client: Client, organizationId: string, contentId: string): Promise<Creative[]> {
  const { data, error } = await client
    .from('content_creatives')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('content_id', contentId)
    .order('version', { ascending: true });
  if (error) throw error;
  return (data ?? []).map(toCreative);
}

export async function getCreative(client: Client, organizationId: string, creativeId: string): Promise<Creative | null> {
  const { data, error } = await client.from('content_creatives').select(COLUMNS).eq('id', creativeId).eq('organization_id', organizationId).maybeSingle();
  if (error) throw error;
  return data ? toCreative(data) : null;
}

// -----------------------------------------------------------------------------
// Review (as the user: RLS + trigger decide)
// -----------------------------------------------------------------------------

async function updateOne(client: Client, organizationId: string, creativeId: string, values: { is_current?: boolean; status?: string }, from: CreativeStatus[]) {
  const { data, error } = await client
    .from('content_creatives')
    .update(values)
    .eq('id', creativeId)
    .eq('organization_id', organizationId)
    .in('status', from)
    .select(COLUMNS)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('creative');
  return toCreative(data);
}

/** Makes a finished version the current one; the database demotes the previous current (and clears its approval). */
export function chooseCreative(client: Client, organizationId: string, creativeId: string): Promise<Creative> {
  return updateOne(client, organizationId, creativeId, { is_current: true }, ['ready', 'approved']);
}

/** Approves the current version (owner/admin; stamped by the database). */
export function approveCreative(client: Client, organizationId: string, creativeId: string): Promise<Creative> {
  return updateOne(client, organizationId, creativeId, { status: 'approved' }, ['ready']);
}

/** Withdraws the approval of the current version (owner/admin). */
export function reopenCreative(client: Client, organizationId: string, creativeId: string): Promise<Creative> {
  return updateOne(client, organizationId, creativeId, { status: 'ready' }, ['approved']);
}

// -----------------------------------------------------------------------------
// Generation (backend: service-role client)
// -----------------------------------------------------------------------------

/** Fails a version left "generating" by a stopped function, so a new one can start. */
export async function expireStaleGenerations(admin: Client, organizationId: string, contentId: string, now = new Date()): Promise<void> {
  const { error } = await admin
    .from('content_creatives')
    .update({ status: 'failed', error_code: 'timeout', completed_at: now.toISOString() })
    .eq('organization_id', organizationId)
    .eq('content_id', contentId)
    .eq('status', 'generating')
    .lt('created_at', new Date(now.getTime() - GENERATION_STALE_MS).toISOString());
  if (error) throw error;
}

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const { code, message, details } = (error ?? {}) as { code?: string; message?: string; details?: string };
  return code === '23505' && `${message ?? ''} ${details ?? ''}`.includes(constraint);
}

/**
 * Creates the next version as "generating". At most one generation per content
 * (unique index): a second one fails with CreativeError("already_generating").
 */
export async function insertGeneratingCreative(
  admin: Client,
  { organizationId, contentId, preset, createdBy }: { organizationId: string; contentId: string; preset: CreativePresetId; createdBy: string | null },
): Promise<Creative> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: last, error: lastError } = await admin
      .from('content_creatives')
      .select('version')
      .eq('content_id', contentId)
      .order('version', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) throw lastError;

    const { data, error } = await admin
      .from('content_creatives')
      .insert({ organization_id: organizationId, content_id: contentId, version: (last?.version ?? 0) + 1, preset, status: 'generating', created_by: createdBy })
      .select(COLUMNS)
      .single();
    if (!error) return toCreative(data);
    if (isUniqueViolation(error, 'content_creatives_one_generating_idx')) throw new CreativeError('already_generating');
    // Two versions numbered at the same time: read the last one again.
    if (!isUniqueViolation(error, 'content_creatives_content_id_version_key')) throw error;
  }
  throw new CreativeError('already_generating');
}

export type CompletedCreative = {
  storagePath: string;
  baseStoragePath: string;
  width: number;
  height: number;
  byteSize: number;
  provider: string;
  model: string;
  quality: ImageQuality;
  /** Null for a recomposition (no new image prompt: the brief points to the source version). */
  prompt: string | null;
  brief: CreativeBrief;
  briefVersion: number;
  costUsd: number | null;
  durationMs: number;
  fallbacks: string[];
  sourceFingerprint: string;
};

/**
 * Marks a version "ready" with its files and origin. It becomes the current
 * version unless the current one is approved (an approval is never dropped
 * silently: the user then chooses it with "Usar este").
 */
export async function completeCreative(admin: Client, creative: Pick<Creative, 'id' | 'contentId'>, done: CompletedCreative, now = new Date()): Promise<Creative> {
  const { data: current, error: currentError } = await admin
    .from('content_creatives')
    .select('id, status')
    .eq('content_id', creative.contentId)
    .eq('is_current', true)
    .maybeSingle();
  if (currentError) throw currentError;

  const { data, error } = await admin
    .from('content_creatives')
    .update({
      status: 'ready',
      is_current: current?.status !== 'approved',
      storage_path: done.storagePath,
      base_storage_path: done.baseStoragePath,
      mime_type: 'image/jpeg',
      width: done.width,
      height: done.height,
      byte_size: done.byteSize,
      provider: done.provider,
      model: done.model,
      quality: done.quality,
      prompt: done.prompt,
      brief: done.brief as unknown as Json,
      brief_version: done.briefVersion,
      cost_usd: done.costUsd,
      duration_ms: Math.max(0, Math.round(done.durationMs)),
      fallbacks: done.fallbacks,
      source_fingerprint: done.sourceFingerprint,
      error_code: null,
      completed_at: now.toISOString(),
    })
    .eq('id', creative.id)
    .eq('status', 'generating')
    .select(COLUMNS)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('creative');
  return toCreative(data);
}

/** Marks a version "failed" with a short code; what was spent and decided so far is kept. */
export async function failCreative(
  admin: Client,
  creativeId: string,
  { errorCode, costUsd = null, durationMs, prompt = null, brief = null, fallbacks = [] }: {
    errorCode: string;
    costUsd?: number | null;
    durationMs: number;
    prompt?: string | null;
    brief?: CreativeBrief | null;
    fallbacks?: string[];
  },
  now = new Date(),
): Promise<void> {
  const { error } = await admin
    .from('content_creatives')
    .update({
      status: 'failed',
      error_code: errorCode,
      cost_usd: costUsd,
      duration_ms: Math.max(0, Math.round(durationMs)),
      prompt,
      brief: brief as unknown as Json,
      fallbacks,
      completed_at: now.toISOString(),
    })
    .eq('id', creativeId)
    .eq('status', 'generating');
  if (error) throw error;
}
