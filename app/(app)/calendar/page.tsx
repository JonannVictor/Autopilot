import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { CalendarBoard, type CalendarEntry } from '@/components/calendar/calendar-board';
import { STATUS_LABELS } from '@/components/content/labels';
import {
  CALENDAR_FORMATS,
  CALENDAR_STATUSES,
  CALENDAR_VIEWS,
  calendarHref,
  calendarRange,
  filterCalendarItems,
  parseCalendarParams,
  rangeTitle,
  shiftDate,
  VIEW_LABELS,
  type CalendarParams,
} from '@/lib/calendar/view';
import { CONTENT_FORMAT_LABELS } from '@/lib/content/constants';
import { listCalendarItems } from '@/lib/content/repository';
import type { ContentItem } from '@/lib/content/types';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { canWorkOnContentDrafts } from '@/lib/organization/roles';
import { localDate } from '@/lib/strategy/engine';
import { getActiveStrategy } from '@/lib/strategy/repository';
import { createClient } from '@/lib/supabase/server';

const FORMAT_LABEL: Record<string, string> = { ...CONTENT_FORMAT_LABELS, carousel: 'Carrossel' };

function toEntry(item: ContentItem): CalendarEntry {
  return {
    id: item.id,
    title: item.title,
    format: item.format,
    pillar: item.pillar,
    objective: item.objective,
    status: item.status,
    plannedDate: item.plannedDate,
  };
}

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Organization and role come from the server-side membership, never from the URL.
  const { organization, role } = await requireCurrentOrganization();
  const canReschedule = canWorkOnContentDrafts(role);
  const today = localDate(new Date());
  const params = parseCalendarParams(await searchParams, today);
  const range = calendarRange(params.view, params.date);
  const supabase = await createClient();

  let dated: ContentItem[];
  let undated: ContentItem[];
  let strategyPillars: string[];
  try {
    const [items, strategy] = await Promise.all([
      listCalendarItems(supabase, organization.id, { start: range.start, end: range.end }),
      getActiveStrategy(supabase, organization.id),
    ]);
    ({ dated, undated } = items);
    strategyPillars = strategy?.pillars.map((pillar) => pillar.name) ?? [];
  } catch (error) {
    console.error('[calendar] load failed', error);
    return (
      <main className="main">
        <Header />
        <div className="alert error" role="alert">
          Não foi possível carregar o calendário agora. Recarregue a página em instantes.
        </div>
      </main>
    );
  }

  const pillars = [...new Set([...strategyPillars, ...[...dated, ...undated].map((item) => item.pillar).filter((pillar): pillar is string => Boolean(pillar))])];
  const shown = filterCalendarItems(dated, params.filters);
  const shownUndated = filterCalendarItems(undated, params.filters);
  const filtered = Boolean(params.filters.format || params.filters.pillar || params.filters.status);
  const href = (changes: Partial<CalendarParams>) => calendarHref({ ...params, ...changes }, today);

  return (
    <main className="main">
      <Header />

      <div className="calendar-page">
        <section className="card calendar-toolbar" aria-label="Navegação do calendário">
          <div className="calendar-nav">
            <Link className="btn small" href={href({ date: shiftDate(params.view, params.date, -1) })} aria-label="Anterior">
              <ChevronLeft size={16} aria-hidden />
            </Link>
            <Link className="btn small" href={href({ date: today })}>
              Hoje
            </Link>
            <Link className="btn small" href={href({ date: shiftDate(params.view, params.date, 1) })} aria-label="Próximo">
              <ChevronRight size={16} aria-hidden />
            </Link>
            <h2 className="calendar-title">{rangeTitle(params.view, params.date)}</h2>
          </div>
          <nav className="review-tabs" aria-label="Visualização">
            {CALENDAR_VIEWS.map((view) => (
              <Link
                key={view}
                href={href({ view })}
                className={`review-tab${view === params.view ? ' active' : ''}`}
                aria-current={view === params.view ? 'page' : undefined}
              >
                {VIEW_LABELS[view]}
              </Link>
            ))}
          </nav>

          <form className="calendar-filters" method="get" action="/calendar" aria-label="Filtros">
            {params.view !== 'month' && <input type="hidden" name="view" value={params.view} />}
            {params.date !== today && <input type="hidden" name="date" value={params.date} />}
            <label>
              <span className="label">Formato</span>
              <select name="format" defaultValue={params.filters.format ?? ''}>
                <option value="">Todos</option>
                {CALENDAR_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {FORMAT_LABEL[format]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label">Pilar</span>
              <select name="pillar" defaultValue={params.filters.pillar ?? ''}>
                <option value="">Todos</option>
                {params.filters.pillar && !pillars.includes(params.filters.pillar) && <option value={params.filters.pillar}>{params.filters.pillar}</option>}
                {pillars.map((pillar) => (
                  <option key={pillar} value={pillar}>
                    {pillar}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span className="label">Status</span>
              <select name="status" defaultValue={params.filters.status ?? ''}>
                <option value="">Todos</option>
                {CALENDAR_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {STATUS_LABELS[status]}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn small primary">
              Filtrar
            </button>
            {filtered && (
              <Link className="btn small ghost" href={href({ filters: { format: null, pillar: null, status: null } })}>
                Limpar filtros
              </Link>
            )}
          </form>
        </section>

        <p className="hint calendar-legend">
          {shown.length} {shown.length === 1 ? 'conteúdo' : 'conteúdos'} neste período{filtered && ' (filtrado)'}.{' '}
          {canReschedule
            ? 'Arraste um rascunho para outro dia ou abra-o para escolher a data. Conteúdo aprovado não muda de data aqui.'
            : 'Somente leitura.'}{' '}
          O calendário não publica nada.
        </p>

        <CalendarBoard
          view={params.view}
          focusDate={params.date}
          today={today}
          days={range.days}
          entries={shown.map(toEntry)}
          undated={shownUndated.map(toEntry)}
          canReschedule={canReschedule}
          dayHref={Object.fromEntries(range.days.map((day) => [day, href({ view: 'day', date: day })]))}
        />
      </div>
    </main>
  );
}

function Header() {
  return (
    <div className="top">
      <div>
        <div className="eyebrow">CONTENT PLANNER</div>
        <h1 className="title">Calendário</h1>
        <div className="sub">Os conteúdos planejados por dia, com formato e status. Nada é publicado a partir daqui.</div>
      </div>
    </div>
  );
}
