// Pure rules of scheduling: time zones (the organization's IANA zone, never
// the server's), the "Agendar" request, when a time may be scheduled and the
// labels the UI shows. No server imports: the UI uses the same functions.
//
// Times are stored as timestamptz (UTC instants). A user types a local date
// and time ("2026-10-05T10:00") that means that wall-clock time in the
// organization's zone; zonedLocalToUtc() turns it into the instant.

import { z } from 'zod';
import { SCHEDULER_POLICY } from './types';

export const DEFAULT_TIME_ZONE = 'America/Sao_Paulo';

/** Whether this is an IANA zone the runtime knows. */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The zone to use: the organization's, or the default when missing or unknown. */
export function resolveTimeZone(zone: string | null | undefined): string {
  return isValidTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;
}

/** Zones offered in /settings (the runtime's list; the default first if missing). */
export function timeZoneOptions(): string[] {
  const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [DEFAULT_TIME_ZONE];
  return list.includes(DEFAULT_TIME_ZONE) ? list : [DEFAULT_TIME_ZONE, ...list];
}

/** "America/Sao_Paulo (GMT-3)": the IANA name and its current offset. */
export function timeZoneOptionLabel(zone: string, at: Date = new Date()): string {
  try {
    const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    return `${zone.replace(/_/g, ' ')}${offset ? ` (${offset})` : ''}`;
  } catch {
    return zone;
  }
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: number, zone: string): Parts {
  let formatter = partsFormatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    partsFormatters.set(zone, formatter);
  }
  const values: Record<string, number> = {};
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return { year: values.year, month: values.month, day: values.day, hour: values.hour, minute: values.minute, second: values.second };
}

/** Offset of the zone at an instant, in ms (local = UTC + offset). */
export function zoneOffsetMs(instant: number, zone: string): number {
  const p = wallClock(instant, zone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * The instant of a wall-clock time in a zone ("2026-10-05T10:00" in
 * America/Sao_Paulo → 2026-10-05T13:00:00Z). A time that does not exist
 * (skipped by a daylight-saving jump) moves forward by the jump; an ambiguous
 * one (repeated when clocks go back) takes the first occurrence. null when
 * the text is not a valid local date and time.
 */
export function zonedLocalToUtc(local: string, zone: string): Date | null {
  const match = LOCAL_DATE_TIME.exec(local);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const naive = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(naive);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;

  // Two passes settle the offset; then the earliest candidate that shows this wall-clock time wins.
  const first = naive - zoneOffsetMs(naive, zone);
  const second = naive - zoneOffsetMs(first, zone);
  const candidates = [...new Set([first, second, naive - zoneOffsetMs(second, zone)])].sort((a, b) => a - b);
  const exact = candidates.find((candidate) => {
    const p = wallClock(candidate, zone);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  });
  if (exact !== undefined) {
    // Ambiguous (clocks went back): an hour earlier may show the same time too.
    const earlier = exact - 60 * 60 * 1000;
    const p = wallClock(earlier, zone);
    const same = p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
    return new Date(same ? earlier : exact);
  }
  // Skipped (clocks jumped forward): the same instant read after the jump.
  return new Date(Math.max(...candidates));
}

/** The wall-clock "YYYY-MM-DDTHH:mm" of an instant in a zone (value of a datetime-local input). */
export function utcToZonedLocal(instant: Date | string, zone: string): string {
  const p = wallClock(new Date(instant).getTime(), zone);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** "sex., 05/10 às 10:00" in the zone. */
export function formatScheduleTime(instant: Date | string, zone: string): string {
  const date = new Date(instant);
  const day = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, weekday: 'short', day: '2-digit', month: '2-digit' }).format(date);
  const time = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  return `${day} às ${time}`;
}

/** "10:00" in the zone. */
export function formatClock(instant: Date | string, zone: string): string {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instant));
}

/** The zone as people read it: "Horário de Brasília" (falls back to the IANA name). */
export function timeZoneLabel(zone: string, at: Date = new Date()): string {
  try {
    const name = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, timeZoneName: 'longGeneric' })
      .formatToParts(at)
      .find((part) => part.type === 'timeZoneName')?.value;
    return name || zone;
  } catch {
    return zone;
  }
}

// -----------------------------------------------------------------------------
// The "Agendar" request
// -----------------------------------------------------------------------------

export const scheduleRequestSchema = z.object({
  contentId: z.uuid(),
  /** Wall-clock time in the organization's zone, "YYYY-MM-DDTHH:mm" (datetime-local). */
  scheduledFor: z.string().regex(LOCAL_DATE_TIME),
});

export type ScheduleTimeProblem = 'invalid' | 'too_soon' | 'too_far';

export const SCHEDULE_TIME_MESSAGES: Record<ScheduleTimeProblem, string> = {
  invalid: 'Data e hora inválidas.',
  too_soon: 'Escolha um horário com pelo menos 5 minutos de antecedência. Para publicar já, use "Publicar agora".',
  too_far: 'Agende para no máximo 90 dias a partir de hoje.',
};

/** The instant to schedule for, or why that time cannot be used. */
export function checkScheduleTime(local: string, zone: string, now: Date): { at: Date } | { problem: ScheduleTimeProblem } {
  const at = zonedLocalToUtc(local, zone);
  if (!at) return { problem: 'invalid' };
  if (at.getTime() < now.getTime() + SCHEDULER_POLICY.minLeadMs) return { problem: 'too_soon' };
  if (at.getTime() > now.getTime() + SCHEDULER_POLICY.maxHorizonMs) return { problem: 'too_far' };
  return { at };
}

/**
 * The time the "Agendar" field starts with: the planned day at 10:00 in the
 * zone when that is still ahead, otherwise the next whole hour at least the
 * minimum lead away.
 */
export function defaultScheduleLocal(plannedDate: string | null, zone: string, now: Date): string {
  if (plannedDate) {
    const planned = zonedLocalToUtc(`${plannedDate}T10:00`, zone);
    if (planned && planned.getTime() >= now.getTime() + SCHEDULER_POLICY.minLeadMs) return utcToZonedLocal(planned, zone);
  }
  const hour = 60 * 60 * 1000;
  const next = Math.ceil((now.getTime() + SCHEDULER_POLICY.minLeadMs) / hour) * hour;
  return utcToZonedLocal(new Date(next), zone);
}
