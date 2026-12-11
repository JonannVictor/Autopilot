// Review and approval rules for content (IA → draft → edit/regenerate →
// approval). Pure: shared by Server Actions, pages and client components.
// The database enforces the same boundaries on its own (0007/0008: who
// approves; 0016: approved content is frozen, history written by a trigger).

import type { ContentStatus } from '@/types/domain';
import { CONTENT_FORMATS, REQUIRED_TEXT, type ContentFormat } from './constants';
import type { ContentItem } from './types';

/** Working states: content still being reviewed (every member edits them). */
export const WORKING_STATUSES = ['draft', 'review'] as const satisfies readonly ContentStatus[];
/** States that carry an approval: content is frozen in them (0016). */
export const APPROVED_STATUSES = ['approved', 'scheduled', 'published', 'archived'] as const satisfies readonly ContentStatus[];

export function isApproved(status: ContentStatus): boolean {
  return (APPROVED_STATUSES as readonly ContentStatus[]).includes(status);
}

/** Approved content is never deleted (0017): it must be reopened for review first. */
export function canDeleteContent(status: ContentStatus): boolean {
  return !isApproved(status);
}

export const APPROVED_NOT_DELETABLE_MESSAGE =
  'Conteúdo aprovado não pode ser excluído. Para removê-lo, reabra-o para revisão e depois exclua o rascunho.';

/** The error the database raises when a delete hits approved content (0017). */
export function isApprovedDeleteError(error: unknown): boolean {
  const { code, hint } = (error ?? {}) as { code?: unknown; hint?: unknown };
  return code === '23514' && hint === 'content_approved_not_deletable';
}

export const PUBLISHED_NOT_REOPENABLE_MESSAGE =
  'Este conteúdo já foi publicado: a publicação é o registro definitivo e o conteúdo não pode mais ser reaberto para revisão.';

/** The error the database raises when reopening content that has a published publication (0019). */
export function isPublishedReopenError(error: unknown): boolean {
  const { code, hint } = (error ?? {}) as { code?: unknown; hint?: unknown };
  return code === '23514' && hint === 'content_published_not_reopenable';
}

// -----------------------------------------------------------------------------
// History (content_item_versions, 0016)
// -----------------------------------------------------------------------------

export const CONTENT_EVENTS = ['generated', 'created', 'edited', 'regenerated', 'rescheduled', 'approved', 'reopened'] as const;
export type ContentEvent = (typeof CONTENT_EVENTS)[number];

export const EVENT_LABELS: Record<ContentEvent, string> = {
  generated: 'Gerado pela IA',
  created: 'Criado',
  edited: 'Editado manualmente',
  regenerated: 'Regenerado pela IA',
  rescheduled: 'Data alterada',
  approved: 'Aprovado',
  reopened: 'Reaberto para revisão',
};

/** Columns of the snapshot (private.content_snapshot) → what the user calls them. */
export const FIELD_LABELS: Record<string, string> = {
  type: 'formato',
  pillar: 'pilar',
  topic: 'tema',
  objective: 'objetivo',
  service_id: 'serviço',
  concept: 'ideia',
  title: 'título',
  caption: 'legenda',
  script: 'roteiro',
  cta: 'CTA',
  visual_brief: 'direção visual',
  planned_date: 'data planejada',
};

export type ContentVersion = {
  id: string;
  contentId: string;
  version: number;
  event: ContentEvent;
  status: ContentStatus;
  changedFields: string[];
  createdBy: string | null;
  createdAt: string;
};

/** The text of a version as it was saved (for "what did the AI write?"). */
export type ContentSnapshot = {
  title: string;
  topic: string | null;
  concept: string | null;
  caption: string | null;
  script: string | null;
  cta: string | null;
};

const AI_EVENTS: readonly ContentEvent[] = ['generated', 'regenerated'];

/** What the rules below read from a version (the /content list loads only this). */
type VersionEvent = Pick<ContentVersion, 'version' | 'event' | 'changedFields'>;

/** The last version the AI wrote (versions in any order), or null. */
export function lastAIVersion<T extends VersionEvent>(versions: T[]): T | null {
  return [...versions].sort((a, b) => b.version - a.version).find((version) => AI_EVENTS.includes(version.event)) ?? null;
}

/** Manual edits made after the AI last wrote the piece (content changed by people). */
export function manualEditsSinceAI<T extends VersionEvent>(versions: T[]): T[] {
  const since = lastAIVersion(versions)?.version ?? 0;
  return versions.filter((version) => version.version > since && version.event === 'edited').sort((a, b) => a.version - b.version);
}

/** Fields people changed after the AI last wrote the piece, in the user's words. */
export function manuallyChangedFields(versions: VersionEvent[]): string[] {
  const fields = new Set(manualEditsSinceAI(versions).flatMap((version) => version.changedFields));
  return Object.keys(FIELD_LABELS)
    .filter((field) => fields.has(field))
    .map((field) => FIELD_LABELS[field]);
}

// -----------------------------------------------------------------------------
// Approval
// -----------------------------------------------------------------------------

type Approvable = Pick<ContentItem, 'status' | 'format' | 'title' | 'caption' | 'script' | 'plannedDate' | 'pillar' | 'objective'>;

/** What stops a piece from being approved (empty: it can be approved). */
export function approvalBlockers(item: Approvable): string[] {
  if (item.status !== 'draft') return ['Só rascunhos podem ser aprovados.'];
  const blockers: string[] = [];
  if (!item.title.trim()) blockers.push('Falta o título.');
  if (!CONTENT_FORMATS.includes(item.format as ContentFormat)) {
    blockers.push('Formato não suportado pela Content Engine.');
  } else {
    const required = REQUIRED_TEXT[item.format as ContentFormat];
    // Fixed order (caption, then script), whatever the order of REQUIRED_TEXT.
    if (required.includes('caption') && !item.caption?.trim()) blockers.push('Falta a legenda.');
    if (required.includes('script') && !item.script?.trim()) blockers.push('Falta o roteiro.');
  }
  if (!item.pillar) blockers.push('Falta o pilar.');
  if (!item.objective) blockers.push('Falta o objetivo.');
  if (!item.plannedDate) blockers.push('Defina a data planejada.');
  return blockers;
}

// -----------------------------------------------------------------------------
// Planned date
// -----------------------------------------------------------------------------

/** How far ahead a piece may be planned. */
export const PLANNED_DATE_MAX_DAYS_AHEAD = 365;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-10-06" + 3 → "2026-10-09" (date-only, no time zone). */
export function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Error for a new planned date, or null when it is acceptable: a real day,
 * from today (organization time zone) up to a year ahead. Keeping the current
 * date is always fine (an old draft can still be edited).
 */
export function plannedDateError(value: string, { today, current }: { today: string; current: string | null }): string | null {
  if (!isIsoDate(value)) return 'Data inválida.';
  if (value === current) return null;
  if (value < today) return 'Escolha hoje ou uma data futura.';
  if (value > addDays(today, PLANNED_DATE_MAX_DAYS_AHEAD)) return 'Planeje no máximo um ano à frente.';
  return null;
}
