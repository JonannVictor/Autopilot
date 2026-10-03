'use client';

import { AlertTriangle, CalendarDays, CalendarX } from 'lucide-react';
import Link from 'next/link';
import { startTransition, useActionState, useOptimistic, useState, type DragEvent } from 'react';
import { rescheduleContentAction } from '@/app/(app)/calendar/actions';
import { FormAlert } from '@/components/auth/form-parts';
import { formatPlannedDate, STATUS_LABELS } from '@/components/content/labels';
import { EmptyState } from '@/components/ui/empty-state';
import { isSameMonth, WEEKDAYS_SHORT, weekday, type CalendarView } from '@/lib/calendar/view';
import { CONTENT_FORMAT_LABELS, OBJECTIVE_LABELS, type ContentObjective } from '@/lib/content/constants';
import { addDays, PLANNED_DATE_MAX_DAYS_AHEAD } from '@/lib/content/review';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import type { ContentStatus, ContentType } from '@/types/domain';

/** What the calendar shows of a piece of content. */
export type CalendarEntry = {
  id: string;
  title: string;
  format: ContentType;
  pillar: string | null;
  objective: ContentObjective | null;
  status: ContentStatus;
  plannedDate: string | null;
  /** The live publication, in words ("Agendado 10:00", "Publicado", "Falhou"). */
  publication: { tone: 'scheduled' | 'published' | 'failed'; label: string } | null;
};

const FORMAT_LABEL: Record<string, string> = { ...CONTENT_FORMAT_LABELS, carousel: 'Carrossel' };
const DRAG_TYPE = 'application/x-autopilot-content';

type Props = {
  view: CalendarView;
  focusDate: string;
  today: string;
  days: string[];
  entries: CalendarEntry[];
  undated: CalendarEntry[];
  /** The user may move drafts (every member). */
  canReschedule: boolean;
  /** Link to the day view of each day shown. */
  dayHref: Record<string, string>;
};

/**
 * Month/week/day grid. Drafts move by drag and drop (optimistic: the card
 * jumps at once, the server confirms or the move is undone with a message) or
 * through the form inside each card, which also works without JavaScript.
 */
export function CalendarBoard({ view, focusDate, today, days, entries, undated, canReschedule, dayHref }: Props) {
  // Dated and undated together: an undated draft dropped on a day moves at once too.
  const [optimistic, move] = useOptimistic([...entries, ...undated], (state, change: { id: string; date: string }) =>
    state.map((entry) => (entry.id === change.id ? { ...entry, plannedDate: change.date } : entry)),
  );
  const withoutDate = optimistic.filter((entry) => !entry.plannedDate);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const maxDate = addDays(today, PLANNED_DATE_MAX_DAYS_AHEAD);
  const movable = (entry: CalendarEntry) => canReschedule && entry.status === 'draft';

  function drop(event: DragEvent, date: string) {
    event.preventDefault();
    setOver(null);
    const id = event.dataTransfer.getData(DRAG_TYPE);
    const entry = optimistic.find((candidate) => candidate.id === id);
    if (!entry || !movable(entry) || entry.plannedDate === date) return;
    if (date < today) {
      setError('Escolha hoje ou uma data futura.');
      return;
    }
    setError(null);
    const formData = new FormData();
    formData.set('content_id', id);
    formData.set('planned_date', date);
    startTransition(async () => {
      move({ id, date });
      const result = await rescheduleContentAction(initialFormState, formData);
      if (result.error) setError(result.error);
    });
  }

  const dropTarget = (date: string) =>
    canReschedule && date >= today
      ? {
          onDragOver: (event: DragEvent) => {
            if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setOver(date);
          },
          onDragLeave: () => setOver((current) => (current === date ? null : current)),
          onDrop: (event: DragEvent) => drop(event, date),
        }
      : {};

  const byDay = new Map<string, CalendarEntry[]>();
  for (const entry of optimistic) {
    if (!entry.plannedDate) continue;
    byDay.set(entry.plannedDate, [...(byDay.get(entry.plannedDate) ?? []), entry]);
  }

  const card = (entry: CalendarEntry, size: 'compact' | 'full') => (
    <EntryCard key={entry.id} entry={entry} size={size} movable={movable(entry)} today={today} maxDate={maxDate} />
  );

  return (
    <div className="calendar-board">
      {error && (
        <div className="alert error" role="alert">
          <AlertTriangle size={14} aria-hidden /> {error}
        </div>
      )}

      {view === 'day' ? (
        <section className="card calendar-day" aria-label={`Conteúdos de ${formatPlannedDate(focusDate)}`} {...dropTarget(focusDate)}>
          {(byDay.get(focusDate) ?? []).length === 0 ? (
            <EmptyState icon={CalendarX} title="Nenhum conteúdo planejado para este dia." />
          ) : (
            <ul className="calendar-day-list">{(byDay.get(focusDate) ?? []).map((entry) => <li key={entry.id}>{card(entry, 'full')}</li>)}</ul>
          )}
        </section>
      ) : (
        <div className={`calendar-grid ${view}`} role="grid" aria-label="Calendário">
          {view === 'month' && !optimistic.some((entry) => entry.plannedDate && isSameMonth(entry.plannedDate, focusDate)) && (
            <p className="calendar-month-empty">Nenhum conteúdo planejado neste mês.</p>
          )}
          <div className="calendar-row calendar-weekdays" role="row">
            {WEEKDAYS_SHORT.map((name) => (
              <div key={name} role="columnheader" className="calendar-weekday">
                {name}
              </div>
            ))}
          </div>
          {Array.from({ length: days.length / 7 }, (_, week) => (
            <div className="calendar-row" role="row" key={days[week * 7]}>
              {days.slice(week * 7, week * 7 + 7).map((day) => {
                const items = byDay.get(day) ?? [];
                const classes = [
                  'calendar-cell',
                  view === 'month' && !isSameMonth(day, focusDate) ? 'outside' : '',
                  day === today ? 'today' : '',
                  day < today ? 'past' : '',
                  over === day ? 'drop' : '',
                  items.length > 0 ? 'has-items' : '',
                ];
                return (
                  <div key={day} role="gridcell" className={classes.filter(Boolean).join(' ')} data-date={day} {...dropTarget(day)}>
                    <Link className="calendar-date" href={dayHref[day] ?? '#'} aria-label={`Ver o dia ${formatPlannedDate(day)}`}>
                      {/* Shown in the week view, and in the month view on phones (agenda list). */}
                      <span className="calendar-date-weekday">{WEEKDAYS_SHORT[weekday(day)]}</span>
                      {Number(day.slice(8, 10))}
                    </Link>
                    {day === today && <span className="calendar-today-tag">Hoje</span>}
                    <ul className="calendar-items">{items.map((entry) => <li key={entry.id}>{card(entry, view === 'week' ? 'full' : 'compact')}</li>)}</ul>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {withoutDate.length > 0 && (
        <section className="card calendar-undated" aria-labelledby="calendar-undated-title">
          <h2 id="calendar-undated-title" className="calendar-undated-title">
            <CalendarDays size={16} aria-hidden /> Sem data planejada ({withoutDate.length})
          </h2>
          <ul className="calendar-items inline">{withoutDate.map((entry) => <li key={entry.id}>{card(entry, 'compact')}</li>)}</ul>
        </section>
      )}
    </div>
  );
}

function EntryCard({ entry, size, movable, today, maxDate }: { entry: CalendarEntry; size: 'compact' | 'full'; movable: boolean; today: string; maxDate: string }) {
  const [state, dispatch, pending] = useActionState<FormState<'plannedDate'>, FormData>(rescheduleContentAction, initialFormState);
  const format = FORMAT_LABEL[entry.format] ?? entry.format;

  return (
    <details
      className={`calendar-entry ${size} status-${entry.status} format-${entry.format}`}
      draggable={movable}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_TYPE, entry.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      data-content-id={entry.id}
    >
      <summary title={`${format} · ${STATUS_LABELS[entry.status]} · ${entry.title}`}>
        <span className={`format-dot ${entry.format}`} aria-hidden />
        <span className="calendar-entry-format">{format}</span>
        <span className="calendar-entry-title">{entry.title}</span>
        <span className={`calendar-entry-status status-${entry.status}`}>{STATUS_LABELS[entry.status]}</span>
        {entry.publication && entry.publication.tone !== 'published' && (
          <span className={`calendar-entry-publication is-${entry.publication.tone}`}>{entry.publication.label}</span>
        )}
        {size === 'full' && entry.pillar && <span className="calendar-entry-pillar">{entry.pillar}</span>}
      </summary>
      <div className="calendar-popover">
        <strong>{entry.title}</strong>
        <p className="hint">
          {format} · {entry.plannedDate ? formatPlannedDate(entry.plannedDate) : 'sem data'} · {STATUS_LABELS[entry.status]}
          {entry.publication && ` · Instagram: ${entry.publication.label}`}
          {entry.pillar && ` · Pilar: ${entry.pillar}`}
          {entry.objective && ` · ${OBJECTIVE_LABELS[entry.objective]}`}
        </p>
        <Link className="link" href={`/content#content-${entry.id}`}>
          Abrir em Conteúdos
        </Link>
        {movable ? (
          <form id={`calendar-move-${entry.id}`} action={dispatch} className="calendar-move">
            <input type="hidden" name="content_id" value={entry.id} />
            <label htmlFor={`calendar-move-${entry.id}-date`} className="label">
              Mudar a data
            </label>
            <div className="calendar-move-row">
              <input
                id={`calendar-move-${entry.id}-date`}
                type="date"
                name="planned_date"
                required
                min={today}
                max={maxDate}
                defaultValue={entry.plannedDate && entry.plannedDate >= today ? entry.plannedDate : today}
              />
              <button type="submit" className="btn small primary" disabled={pending}>
                {pending ? 'Movendo…' : 'Mover'}
              </button>
            </div>
            <FormAlert state={state} />
          </form>
        ) : (
          entry.status !== 'draft' && (
            <p className="hint">Conteúdo {STATUS_LABELS[entry.status].toLowerCase()}: a data só muda depois de reabri-lo para revisão.</p>
          )
        )}
      </div>
    </details>
  );
}
