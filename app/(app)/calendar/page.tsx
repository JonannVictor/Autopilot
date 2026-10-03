import { ChevronLeft, ChevronRight, SlidersHorizontal, X } from 'lucide-react';
import Link from 'next/link';
import { LinkPending } from '@/components/app/link-pending';
import { CalendarBoard, type CalendarEntry } from '@/components/calendar/calendar-board';
import { STATUS_LABELS } from '@/components/content/labels';
import { PageHeader } from '@/components/ui/page-header';
import {
  calendarStatus,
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
import { listPublicationsByContent } from '@/lib/publishing/repository';
import type { Publication } from '@/lib/publishing/types';
import { getOrganizationTimeZone } from '@/lib/scheduler/repository';
import { formatClock, formatScheduleTime } from '@/lib/scheduler/validation';
import { localDate } from '@/lib/strategy/engine';
import { getActiveStrategy } from '@/lib/strategy/repository';
import { createClient } from '@/lib/supabase/server';

const FORMAT_LABEL: Record<string, string> = { ...CONTENT_FORMAT_LABELS, carousel: 'Carrossel' };

/** The publication in words, times in the organization's zone. */
function publicationChip(publication: Publication | undefined, zone: string): CalendarEntry['publication'] {
  if (!publication) return null;
  switch (publication.status) {
    case 'scheduled':
      return publication.scheduledFor ? { tone: 'scheduled', label: `Agendado ${formatClock(publication.scheduledFor, zone)}` } : null;
    case 'pending':
      return { tone: 'scheduled', label: publication.nextRetryAt ? `Nova tentativa ${formatScheduleTime(publication.nextRetryAt, zone)}` : 'Nova tentativa' };
    case 'publishing':
      return { tone: 'scheduled', label: 'Publicando' };
    case 'published':
      return { tone: 'published', label: 'Publicado' };
    case 'failed':
      return { tone: 'failed', label: 'Falhou' };
    default:
      return null;
  }
}

function toEntry(item: ContentItem, publications: Map<string, Publication>, zone: string): CalendarEntry {
  const publication = publications.get(item.id);
  return {
    id: item.id,
    title: item.title,
    format: item.format,
    pillar: item.pillar,
    objective: item.objective,
    status: calendarStatus(item.status, publication?.status ?? null),
    plannedDate: item.plannedDate,
    publication: publicationChip(publication, zone),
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
  let publications: Map<string, Publication>;
  let zone: string;
  try {
    const [items, strategy, publicationRows, timeZone] = await Promise.all([
      listCalendarItems(supabase, organization.id, { start: range.start, end: range.end }),
      getActiveStrategy(supabase, organization.id),
      listPublicationsByContent(supabase, organization.id),
      getOrganizationTimeZone(supabase, organization.id),
    ]);
    ({ dated, undated } = items);
    publications = publicationRows;
    zone = timeZone;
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
  const shown = filterCalendarItems(dated.map((item) => toEntry(item, publications, zone)), params.filters);
  const shownUndated = filterCalendarItems(undated.map((item) => toEntry(item, publications, zone)), params.filters);
  const href = (changes: Partial<CalendarParams>) => calendarHref({ ...params, ...changes }, today);
  const noFilters = { format: null, pillar: null, status: null };
  // Each active filter as a chip that removes only itself.
  const activeFilters = [
    params.filters.format && { label: `Formato: ${FORMAT_LABEL[params.filters.format]}`, href: href({ filters: { ...params.filters, format: null } }) },
    params.filters.pillar && { label: `Pilar: ${params.filters.pillar}`, href: href({ filters: { ...params.filters, pillar: null } }) },
    params.filters.status && { label: `Status: ${STATUS_LABELS[params.filters.status]}`, href: href({ filters: { ...params.filters, status: null } }) },
  ].filter((filter): filter is { label: string; href: string } => Boolean(filter));
  const filtered = activeFilters.length > 0;

  return (
    <main className="main">
      <Header />

      <div className="calendar-page">
        <section className="card calendar-toolbar" aria-label="Navegação do calendário">
          <div className="calendar-nav">
            <div className="calendar-stepper">
              <Link className="btn small icon" href={href({ date: shiftDate(params.view, params.date, -1) })} aria-label="Anterior">
                <ChevronLeft size={16} aria-hidden />
                <LinkPending />
              </Link>
              <Link className="btn small" href={href({ date: today })}>
                Hoje
                <LinkPending />
              </Link>
              <Link className="btn small icon" href={href({ date: shiftDate(params.view, params.date, 1) })} aria-label="Próximo">
                <ChevronRight size={16} aria-hidden />
                <LinkPending />
              </Link>
            </div>
            <h2 className="calendar-title">{rangeTitle(params.view, params.date)}</h2>
          </div>

          <div className="calendar-controls">
            <nav className="segmented" aria-label="Visualização">
              {CALENDAR_VIEWS.map((view) => (
                <Link
                  key={view}
                  href={href({ view })}
                  className={`segmented-item${view === params.view ? ' active' : ''}`}
                  aria-current={view === params.view ? 'page' : undefined}
                >
                  {VIEW_LABELS[view]}
                  <LinkPending />
                </Link>
              ))}
            </nav>

            <details className="calendar-filter-menu" open={filtered || undefined}>
              <summary className={`btn small${filtered ? ' active' : ''}`}>
                <SlidersHorizontal size={14} aria-hidden /> Filtros{filtered && <span className="count">{activeFilters.length}</span>}
              </summary>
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
                <div className="calendar-filter-actions">
                  {filtered && (
                    <Link className="btn small ghost" href={href({ filters: noFilters })}>
                      Limpar filtros
                      <LinkPending />
                    </Link>
                  )}
                  <button type="submit" className="btn small primary">
                    Filtrar
                  </button>
                </div>
              </form>
            </details>
          </div>
        </section>

        {filtered && (
          <ul className="filter-chips" aria-label="Filtros ativos">
            {activeFilters.map((filter) => (
              <li key={filter.label}>
                <Link className="pill filter-chip" href={filter.href} aria-label={`Remover filtro ${filter.label}`}>
                  {filter.label} <X size={12} aria-hidden />
                  <LinkPending />
                </Link>
              </li>
            ))}
          </ul>
        )}

        <div className="calendar-legend">
          <span className="calendar-count">
            <strong>{shown.length}</strong> {shown.length === 1 ? 'conteúdo' : 'conteúdos'} neste período{filtered && ' (filtrado)'}
          </span>
          <ul className="legend" aria-label="Legenda">
            {(['post', 'story', 'reel'] as const).map((format) => (
              <li key={format}>
                <span className={`format-dot ${format}`} aria-hidden /> {FORMAT_LABEL[format]}
              </li>
            ))}
            <li>
              <span className="status-bar status-draft" aria-hidden /> Rascunho
            </li>
            <li>
              <span className="status-bar status-approved" aria-hidden /> Aprovado
            </li>
          </ul>
        </div>

        <CalendarBoard
          view={params.view}
          focusDate={params.date}
          today={today}
          days={range.days}
          entries={shown}
          undated={shownUndated}
          canReschedule={canReschedule}
          dayHref={Object.fromEntries(range.days.map((day) => [day, href({ view: 'day', date: day })]))}
        />

        <p className="hint calendar-help">
          {canReschedule
            ? 'Arraste um rascunho para outro dia ou abra-o para escolher a data. Conteúdo aprovado não muda de data aqui.'
            : 'Somente leitura.'}{' '}
          O calendário não publica nada.
        </p>
      </div>
    </main>
  );
}

function Header() {
  return (
    <PageHeader
      eyebrow="Content Planner"
      title="Calendário"
      description="Os conteúdos planejados por dia, com formato, status e horário agendado. Nada é publicado a partir daqui."
    />
  );
}
