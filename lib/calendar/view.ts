// Calendar (/calendar) view logic: which days a month/week/day view shows,
// navigation, filters from the URL and filtering. Pure (no server imports):
// the page and the client board both use it. Weeks start on Sunday (pt-BR).
// Dates are date-only strings (YYYY-MM-DD), like content_items.planned_date.

import { addDays, isIsoDate } from '@/lib/content/review';
import type { PublicationStatus } from '@/lib/publishing/types';
import type { ContentStatus, ContentType } from '@/types/domain';

export const CALENDAR_VIEWS = ['month', 'week', 'day'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];

export const VIEW_LABELS: Record<CalendarView, string> = { month: 'Mês', week: 'Semana', day: 'Dia' };

export const CALENDAR_FORMATS = ['post', 'story', 'reel', 'carousel'] as const satisfies readonly ContentType[];
export const CALENDAR_STATUSES = ['draft', 'review', 'approved', 'scheduled', 'published', 'archived', 'rejected'] as const satisfies readonly ContentStatus[];

export type CalendarFilters = {
  format: ContentType | null;
  pillar: string | null;
  status: ContentStatus | null;
};

export type CalendarParams = { view: CalendarView; date: string; filters: CalendarFilters };

export type CalendarRange = {
  /** First and last day shown (both included). */
  start: string;
  end: string;
  /** Every day shown, in order. */
  days: string[];
};

type SearchParams = Record<string, string | string[] | undefined>;

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

function oneOf<T extends string>(values: readonly T[], value: string): T | null {
  return values.find((candidate) => candidate === value) ?? null;
}

/**
 * Reads view, date and filters from the URL. Anything unknown is ignored
 * (never an error): an edited URL only falls back to the defaults.
 */
export function parseCalendarParams(params: SearchParams, today: string): CalendarParams {
  const view = oneOf(CALENDAR_VIEWS, single(params.view)) ?? 'month';
  const rawDate = single(params.date);
  const date = isIsoDate(rawDate) ? rawDate : today;
  const pillar = single(params.pillar);
  return {
    view,
    date,
    filters: {
      format: oneOf(CALENDAR_FORMATS, single(params.format)),
      pillar: pillar && pillar.length <= 60 ? pillar : null,
      status: oneOf(CALENDAR_STATUSES, single(params.status)),
    },
  };
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function monthEnd(date: string): string {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function span(start: string, end: string): string[] {
  const days: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Days shown: whole weeks covering the month, the week of the date, or the day. */
export function calendarRange(view: CalendarView, date: string): CalendarRange {
  let start: string;
  let end: string;
  if (view === 'day') {
    start = end = date;
  } else if (view === 'week') {
    start = addDays(date, -weekday(date));
    end = addDays(start, 6);
  } else {
    const first = monthStart(date);
    const last = monthEnd(date);
    start = addDays(first, -weekday(first));
    end = addDays(last, 6 - weekday(last));
  }
  return { start, end, days: span(start, end) };
}

/** The date of the previous (-1) or next (+1) month/week/day. */
export function shiftDate(view: CalendarView, date: string, direction: -1 | 1): string {
  if (view === 'day') return addDays(date, direction);
  if (view === 'week') return addDays(date, 7 * direction);
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + direction, 1)).toISOString().slice(0, 10);
}

export function isSameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

/**
 * The status the calendar shows: the content's own, except that approved
 * content with a live publication reads as "Agendado" (scheduled, waiting for
 * a retry, being published) or "Publicado". content_items.status is not
 * changed by publishing (0019): the publication is the record.
 */
export function calendarStatus(status: ContentStatus, publication: PublicationStatus | null): ContentStatus {
  if (status !== 'approved' && status !== 'scheduled') return status;
  if (publication === 'published') return 'published';
  if (publication === 'scheduled' || publication === 'pending' || publication === 'publishing') return 'scheduled';
  return status;
}

type Filterable = { format: ContentType; pillar: string | null; status: ContentStatus };

export function matchesFilters(item: Filterable, filters: CalendarFilters): boolean {
  if (filters.format && item.format !== filters.format) return false;
  if (filters.pillar && item.pillar !== filters.pillar) return false;
  if (filters.status && item.status !== filters.status) return false;
  return true;
}

export function filterCalendarItems<T extends Filterable>(items: T[], filters: CalendarFilters): T[] {
  return items.filter((item) => matchesFilters(item, filters));
}

/** URL of the calendar with these params (defaults omitted). */
export function calendarHref({ view, date, filters }: CalendarParams, today: string): string {
  const query = new URLSearchParams();
  if (view !== 'month') query.set('view', view);
  if (date !== today) query.set('date', date);
  if (filters.format) query.set('format', filters.format);
  if (filters.pillar) query.set('pillar', filters.pillar);
  if (filters.status) query.set('status', filters.status);
  const search = query.toString();
  return search ? `/calendar?${search}` : '/calendar';
}

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const WEEKDAYS_LONG = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

function dayMonth(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

/** "outubro de 2026" · "04/10 a 10/10/2026" · "segunda-feira, 05/10/2026". */
export function rangeTitle(view: CalendarView, date: string): string {
  const year = date.slice(0, 4);
  if (view === 'month') return `${MONTHS[Number(date.slice(5, 7)) - 1]} de ${year}`;
  if (view === 'day') return `${WEEKDAYS_LONG[weekday(date)]}, ${dayMonth(date)}/${year}`;
  const { start, end } = calendarRange('week', date);
  return `${dayMonth(start)} a ${dayMonth(end)}/${end.slice(0, 4)}`;
}
