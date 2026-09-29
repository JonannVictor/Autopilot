// Strategy data access (content_strategies). Framework-agnostic like the Brand
// Brain repository: receives a Supabase client running as the signed-in user.
// Permissions (owner/admin write), the version number and the lifecycle
// (draft → active → archived) are enforced by the database (migration 0013);
// every query is also scoped to the organization resolved on the server.

import type { SupabaseClient } from '@supabase/supabase-js';
import { RecordNotWritableError } from '@/lib/brand/repository';
import type { StrategyStatus } from '@/types/domain';
import type { Database, Json, Tables } from '@/types/database';
import type { GeneratedStrategy } from './engine';
import {
  STRATEGY_FORMATS,
  type ContentStrategy,
  type StrategyDraftEdit,
  type StrategyFrequency,
  type StrategyGeneration,
  type StrategyPillar,
  type StrategyPlan,
} from './types';

type Client = SupabaseClient<Database>;
export type ContentStrategyRow = Tables<'content_strategies'>;

const COLUMNS =
  'id, organization_id, version, status, objective, strategy_context, pillars, formats, frequency, period_start, period_end, generation_meta, created_by, created_at, updated_at';

// -----------------------------------------------------------------------------
// Row ↔ domain (tolerant: jsonb written by older code or by hand never crashes a page)
// -----------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0);
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);

function parsePillars(value: Json): StrategyPillar[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    isRecord(item) && typeof item.name === 'string'
      ? [
          {
            name: item.name,
            description: text(item.description),
            percentage: count(item.percentage),
            topics: strings(item.topics),
            services: strings(item.services),
          },
        ]
      : [],
  );
}

function parseFormats(value: Json): StrategyPlan['formats'] {
  const source = isRecord(value) ? value : {};
  return Object.fromEntries(
    STRATEGY_FORMATS.map((format) => {
      const entry = isRecord(source[format]) ? source[format] : {};
      return [format, { share: count(entry.share), purpose: text(entry.purpose) }];
    }),
  ) as StrategyPlan['formats'];
}

function parseFrequency(value: Json): StrategyFrequency {
  const source = isRecord(value) ? value : {};
  return { posts: count(source.posts), stories: count(source.stories), reels: count(source.reels) };
}

function parseGeneration(value: Json): StrategyGeneration | null {
  if (!isRecord(value) || value.source !== 'ai') return null;
  return {
    source: 'ai',
    task: text(value.task),
    provider: text(value.provider),
    model: text(value.model),
    generatedAt: text(value.generatedAt),
    brandCompleteness: count(value.brandCompleteness),
    warnings: strings(value.warnings),
    editedAt: typeof value.editedAt === 'string' ? value.editedAt : null,
  };
}

export function toContentStrategy(row: ContentStrategyRow): ContentStrategy {
  return {
    id: row.id,
    version: row.version,
    status: row.status as StrategyStatus,
    objective: row.objective,
    summary: row.strategy_context ?? '',
    pillars: parsePillars(row.pillars),
    formats: parseFormats(row.formats),
    frequency: parseFrequency(row.frequency),
    periodStart: row.period_start,
    periodEnd: row.period_end,
    generation: parseGeneration(row.generation_meta),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The editable content of a strategy → columns. The frequency is never edited here (settings). */
function planColumns(plan: Omit<StrategyPlan, 'frequency'>) {
  return {
    objective: plan.objective,
    strategy_context: plan.summary || null,
    pillars: plan.pillars,
    formats: plan.formats,
  } satisfies Database['public']['Tables']['content_strategies']['Update'];
}

// -----------------------------------------------------------------------------
// Reads
// -----------------------------------------------------------------------------

/** Newest version first. */
export async function listStrategies(client: Client, organizationId: string, { limit = 20 } = {}): Promise<ContentStrategy[]> {
  const { data, error } = await client
    .from('content_strategies')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .order('version', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []).map(toContentStrategy);
}

async function getLatestByStatus(client: Client, organizationId: string, status: StrategyStatus): Promise<ContentStrategy | null> {
  const { data, error } = await client
    .from('content_strategies')
    .select(COLUMNS)
    .eq('organization_id', organizationId)
    .eq('status', status)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? toContentStrategy(data) : null;
}

/** The strategy the Autopilot follows (at most one per organization). */
export function getActiveStrategy(client: Client, organizationId: string) {
  return getLatestByStatus(client, organizationId, 'active');
}

/** The draft waiting for review (older drafts are archived when a new one is created). */
export function getLatestDraft(client: Client, organizationId: string) {
  return getLatestByStatus(client, organizationId, 'draft');
}

// -----------------------------------------------------------------------------
// Writes (owner/admin: RLS)
// -----------------------------------------------------------------------------

/** Saves a generated strategy as the organization's draft; any previous draft is archived. */
export async function createStrategyDraft(client: Client, organizationId: string, generated: GeneratedStrategy): Promise<ContentStrategy> {
  const { data, error } = await client
    .from('content_strategies')
    .insert({
      organization_id: organizationId,
      ...planColumns(generated.plan),
      frequency: generated.plan.frequency,
      period_start: generated.periodStart,
      period_end: generated.periodEnd,
      generation_meta: generated.generation,
    })
    .select(COLUMNS)
    .single();
  if (error) throw error;

  const { error: archiveError } = await client
    .from('content_strategies')
    .update({ status: 'archived' })
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .neq('id', data.id);
  if (archiveError) throw archiveError;

  return toContentStrategy(data);
}

/**
 * Saves the user's edits to a draft. Only drafts are editable (active
 * strategies change through a new draft). Format shares are kept: they come
 * from the frequency, not from the form.
 */
export async function updateStrategyDraft(
  client: Client,
  organizationId: string,
  strategyId: string,
  edit: StrategyDraftEdit,
  { now = () => new Date() }: { now?: () => Date } = {},
): Promise<ContentStrategy> {
  const current = await client
    .from('content_strategies')
    .select('formats, generation_meta')
    .eq('id', strategyId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .maybeSingle();
  if (current.error) throw current.error;
  if (!current.data) throw new RecordNotWritableError('strategy');

  const saved = parseFormats(current.data.formats);
  const formats = Object.fromEntries(
    STRATEGY_FORMATS.map((format) => [format, { share: saved[format].share, purpose: edit.formatPurposes[format] }]),
  ) as StrategyPlan['formats'];
  const meta = isRecord(current.data.generation_meta) ? current.data.generation_meta : {};
  const { data, error } = await client
    .from('content_strategies')
    .update({
      ...planColumns({ objective: edit.objective, summary: edit.summary, pillars: edit.pillars, formats }),
      generation_meta: { ...meta, editedAt: now().toISOString() },
    })
    .eq('id', strategyId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .select(COLUMNS)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new RecordNotWritableError('strategy');
  return toContentStrategy(data);
}

/** Discards a draft (kept as archived history). */
export async function discardStrategyDraft(client: Client, organizationId: string, strategyId: string): Promise<void> {
  const { data, error } = await client
    .from('content_strategies')
    .update({ status: 'archived' })
    .eq('id', strategyId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .select('id');
  if (error) throw error;
  if (!data || data.length === 0) throw new RecordNotWritableError('strategy');
}

/**
 * Activates a draft: the current active strategy is archived in the same
 * transaction (public.activate_content_strategy). The organization check is
 * repeated here so a draft of another organization the user also manages can
 * never be activated from this one.
 */
export async function activateStrategy(client: Client, organizationId: string, strategyId: string): Promise<ContentStrategy> {
  const owned = await client
    .from('content_strategies')
    .select('id')
    .eq('id', strategyId)
    .eq('organization_id', organizationId)
    .eq('status', 'draft')
    .maybeSingle();
  if (owned.error) throw owned.error;
  if (!owned.data) throw new RecordNotWritableError('strategy');

  const { data, error } = await client.rpc('activate_content_strategy', { p_strategy_id: strategyId });
  if (error) {
    if (error.code === 'P0002') throw new RecordNotWritableError('strategy');
    throw error;
  }
  return toContentStrategy(data);
}
