// Display helpers for content, shared by server pages and client cards (no
// 'use client': values exported from a client module are client references on
// the server).

import type { ContentFormat } from '@/lib/content/constants';
import type { ContentStatus } from '@/types/domain';

export const STATUS_LABELS: Record<ContentStatus, string> = {
  draft: 'Rascunho',
  review: 'Em revisão',
  approved: 'Aprovado',
  scheduled: 'Agendado',
  published: 'Publicado',
  archived: 'Arquivado',
  rejected: 'Rejeitado',
};

export const SCRIPT_LABELS: Record<ContentFormat, string> = { post: 'Roteiro', story: 'Telas do story', reel: 'Roteiro do reel' };

/** "2026-10-06" → "ter. 06/10" (date-only: no time zone shift). */
export function formatPlannedDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
  return `${weekday} ${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
}
