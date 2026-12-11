import { CalendarDays, CheckCircle2, Layers, ListChecks } from 'lucide-react';
import Link from 'next/link';
import { z } from 'zod';
import { LinkPending } from '@/components/app/link-pending';
import { ContentCard, type CardItem } from '@/components/content/content-card';
import { ContentGenerator, type ContentGeneratorProps } from '@/components/content/content-generator';
import { formatDay } from '@/components/strategy/strategy-view';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { FORMAT_ICONS, PillarExecution } from '@/components/ui/visuals';
import { CONTENT_FORMAT_LABELS, CONTENT_FORMATS, FORMAT_FREQUENCY_KEY } from '@/lib/content/constants';
import { planNextBatch } from '@/lib/content/engine';
import { CONTENT_ERROR_MESSAGES } from '@/lib/content/errors';
import { loadContentPage, type ContentPageData } from '@/lib/content/page-data';
import type { ContentCreatives } from '@/lib/creative/view';
import { isApproved } from '@/lib/content/review';
import type { ContentHistoryEntry, ContentItem } from '@/lib/content/types';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { canApproveContent, canPublish, canWorkOnContentDrafts } from '@/lib/organization/roles';
import { publishChecklist } from '@/lib/publishing/validation';
import { defaultScheduleLocal, timeZoneLabel } from '@/lib/scheduler/validation';
import { STRATEGY_PERIOD_DAYS } from '@/lib/strategy/constants';
import { strategyReadiness } from '@/lib/strategy/readiness';
import type { ContentStrategy } from '@/lib/strategy/types';
import { weeklyTotal, type PostingFrequency } from '@/lib/settings/frequency';
import { createClient } from '@/lib/supabase/server';

const CYCLE_WEEKS = STRATEGY_PERIOD_DAYS / 7;

/** A piece without creatives data (never expected: every listed piece has an entry). */
const NO_CREATIVES: ContentCreatives = {
  supported: false,
  versions: [],
  readiness: { ready: false, checks: [], missing: [] },
};

type Batch = { key: string; start: string | null; end: string | null; items: ContentItem[] };

/** Review tabs of /content (?status=…). */
const REVIEW_TABS = [
  { key: 'all', label: 'Todos' },
  { key: 'review', label: 'Para revisar' },
  { key: 'approved', label: 'Aprovados' },
  { key: 'archived', label: 'Arquivados' },
] as const;
type ReviewTab = (typeof REVIEW_TABS)[number]['key'];

function inTab(item: ContentItem, tab: ReviewTab): boolean {
  if (tab === 'review') return item.status === 'draft' || item.status === 'review';
  if (tab === 'approved') return isApproved(item.status) && item.status !== 'archived';
  if (tab === 'archived') return item.status === 'archived';
  return item.status !== 'archived';
}

/** Items generated together (same batch) form a week of the plan; manual/older items group by themselves. */
function groupByBatch(items: ContentItem[]): Batch[] {
  const batches = new Map<string, Batch>();
  for (const item of items) {
    const key = item.generation?.batchId || `item:${item.id}`;
    const batch = batches.get(key) ?? { key, start: null, end: null, items: [] };
    batch.items.push(item);
    if (item.plannedDate) {
      if (!batch.start || item.plannedDate < batch.start) batch.start = item.plannedDate;
      if (!batch.end || item.plannedDate > batch.end) batch.end = item.plannedDate;
    }
    batches.set(key, batch);
  }
  return [...batches.values()].sort((a, b) => (a.start ?? '9999').localeCompare(b.start ?? '9999'));
}

export default async function ContentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Organization and role come from the server-side membership, never from the URL.
  const { organization, role } = await requireCurrentOrganization();
  const canWork = canWorkOnContentDrafts(role);
  const canApprove = canApproveContent(role);
  const mayPublish = canPublish(role);
  const params = await searchParams;
  const tab: ReviewTab = REVIEW_TABS.find((candidate) => candidate.key === params.status)?.key ?? 'all';
  // One piece opened from the URL: its editor, dialogs and history come rendered by the server.
  const focusId = z.uuid().safeParse(params.item).data ?? null;
  const supabase = await createClient();

  let data: ContentPageData;
  try {
    data = await loadContentPage(supabase, organization, { focusId });
  } catch (error) {
    console.error('[content] load failed', error);
    return (
      <main className="main">
        <Header />
        <div className="alert error" role="alert">
          Não foi possível carregar os conteúdos agora. Recarregue a página em instantes.
        </div>
      </main>
    );
  }

  const { context, strategy, cycle, items, services } = data;
  const readiness = strategyReadiness(context);
  const plan = strategy ? planNextBatch({ context, strategy, history: cycle }, new Date()) : null;

  let blocked: ContentGeneratorProps['blocked'] = null;
  if (!readiness.ready) blocked = { code: 'incomplete_brand', message: CONTENT_ERROR_MESSAGES.incomplete_brand };
  else if (!strategy) blocked = { code: 'no_strategy', message: CONTENT_ERROR_MESSAGES.no_strategy };
  else if (!plan) blocked = { code: 'cycle_complete', message: CONTENT_ERROR_MESSAGES.cycle_complete };

  const count = (format: string) => plan?.slots.filter((slot) => slot.format === format).length ?? 0;
  const next = plan ? { start: plan.window.start, end: plan.window.end, posts: count('post'), stories: count('story'), reels: count('reel') } : null;

  const serviceNames = new Map(services.map((service) => [service.id, service.name]));
  // Shared by every card (sent once to the browser); a card only adds its own inactive service.
  const activeServices = services.filter((service) => service.active).map(({ id, name }) => ({ id, name }));
  const strategyPillars = strategy?.pillars.map((pillar) => pillar.name) ?? [];
  const focusHref = (id: string) => `/content?${tab === 'all' ? '' : `status=${tab}&`}item=${id}#content-${id}`;
  const counts: Record<ReviewTab, number> = {
    all: items.filter((item) => inTab(item, 'all')).length,
    review: items.filter((item) => inTab(item, 'review')).length,
    approved: items.filter((item) => inTab(item, 'approved')).length,
    archived: items.filter((item) => inTab(item, 'archived')).length,
  };
  const shown = items.filter((item) => inTab(item, tab));
  const now = new Date();
  const zoneLabel = timeZoneLabel(data.timeZone, now);

  return (
    <main className="main">
      <Header />

      <div className="page-stack content-page">
        {strategy && <CycleSummary strategy={strategy} frequency={context.settings.postingFrequency} cycle={cycle} />}

        {canWork && <ContentGenerator blocked={blocked} next={next} />}

        {items.length === 0 ? (
          <section className="card">
            <EmptyState
              as="h2"
              icon={Layers}
              title="Nenhum conteúdo ainda"
              action={
                !strategy && (
                  <Link className="btn" href="/strategy">
                    Ir para Estratégia
                    <LinkPending />
                  </Link>
                )
              }
            >
              {strategy
                ? 'Gere a primeira semana de conteúdos a partir da estratégia ativa.'
                : 'Os conteúdos seguem a estratégia ativa. Ative uma estratégia para começar.'}
            </EmptyState>
          </section>
        ) : (
          <section className="content-queue" aria-label="Conteúdos">
            <div className="queue-toolbar">
              <nav className="segmented" aria-label="Filtrar por status">
                {REVIEW_TABS.map(({ key, label }) => (
                  <Link
                    key={key}
                    href={key === 'all' ? '/content' : `/content?status=${key}`}
                    className={`segmented-item${key === tab ? ' active' : ''}`}
                    aria-current={key === tab ? 'page' : undefined}
                  >
                    {label} <span className="count">{counts[key]}</span>
                    <LinkPending />
                  </Link>
                ))}
              </nav>
              <Link className="btn small ghost" href="/calendar">
                <CalendarDays size={14} aria-hidden /> Ver no calendário
                <LinkPending />
              </Link>
            </div>
            <p className="hint queue-hint">
              {counts.review === 0
                ? 'Nenhum rascunho aguardando revisão.'
                : canApprove
                  ? `${counts.review} ${counts.review === 1 ? 'rascunho aguarda' : 'rascunhos aguardam'} revisão e aprovação.`
                  : `${counts.review} ${counts.review === 1 ? 'rascunho aguarda' : 'rascunhos aguardam'} revisão. A aprovação é feita por proprietários e administradores.`}{' '}
              Só vai ao ar o que for aprovado e publicado ou agendado por um proprietário ou administrador.
            </p>

            {shown.length === 0 ? (
              <div className="card">
                <EmptyState
                  icon={tab === 'approved' ? CheckCircle2 : ListChecks}
                  title={tab === 'approved' ? 'Nenhum conteúdo aprovado ainda.' : tab === 'archived' ? 'Nenhum conteúdo arquivado.' : 'Nenhum rascunho para revisar.'}
                />
              </div>
            ) : (
              groupByBatch(shown).map((batch) => (
                <section key={batch.key} className="content-batch" aria-label={batchLabel(batch)}>
                  <h2 className="batch-title">
                    {batchLabel(batch)} <span className="count">{batch.items.length}</span>
                  </h2>
                  <div className="content-list">
                    {batch.items.map((item) => {
                      const editable = canWork && item.status === 'draft';
                      const ownService =
                        item.serviceId && !activeServices.some((service) => service.id === item.serviceId)
                          ? { id: item.serviceId, name: `${serviceNames.get(item.serviceId) ?? 'Serviço'} (inativo)` }
                          : null;
                      const creatives = data.creatives.get(item.id) ?? NO_CREATIVES;
                      const publication = data.publications.get(item.id) ?? null;
                      // The publishing panel shows up once the text is approved (or something was published).
                      const publishing =
                        item.status === 'approved' || item.status === 'scheduled' || publication
                          ? {
                              publication,
                              timeZone: data.timeZone,
                              timeZoneLabel: zoneLabel,
                              accountName: data.socialAccount.accountName,
                              defaultScheduleAt: defaultScheduleLocal(item.plannedDate, data.timeZone, now),
                              checklist: publishChecklist({
                                contentStatus: item.status,
                                contentType: item.format,
                                readiness: creatives.readiness,
                                account: data.socialAccount,
                                canPublish: mayPublish,
                              }),
                            }
                          : null;
                      return (
                        <ContentCard
                          key={item.id}
                          item={toCardItem(item)}
                          serviceName={item.serviceId ? (serviceNames.get(item.serviceId) ?? null) : null}
                          pillarIndex={item.pillar ? strategyPillars.indexOf(item.pillar) : -1}
                          editable={editable}
                          regenerable={editable && Boolean(strategy) && item.strategyId === strategy?.id && strategyPillars.includes(item.pillar ?? '')}
                          pillars={strategyPillars}
                          services={activeServices}
                          ownService={ownService}
                          canApprove={canApprove}
                          history={data.versions.get(item.id)}
                          approverName={item.approvedBy ? (data.approvers[item.approvedBy] ?? null) : null}
                          expanded={item.id === focusId ? data.focus : null}
                          focusHref={focusHref(item.id)}
                          creatives={creatives}
                          canGenerateCreative={canWork}
                          publishing={publishing}
                          canPublish={mayPublish}
                        />
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </section>
        )}
      </div>
    </main>
  );
}

function Header() {
  return (
    <PageHeader
      eyebrow="Content Engine"
      title="Conteúdos"
      description="Produza, revise, aprove e publique ou agende o plano de conteúdo da estratégia ativa."
    />
  );
}

/** Only what the card shows or edits goes to the browser. */
function toCardItem(item: ContentItem): CardItem {
  const { id, format, status, plannedDate, title, concept, topic, objective, pillar, serviceId, script, caption, cta, visualBrief, approvedAt, updatedAt } =
    item;
  const warnings = item.generation?.warnings ?? [];
  return { id, format, status, plannedDate, title, concept, topic, objective, pillar, serviceId, script, caption, cta, visualBrief, approvedAt, updatedAt, warnings };
}

function batchLabel(batch: Batch): string {
  if (!batch.start || !batch.end) return 'Sem data planejada';
  return batch.start === batch.end ? formatDay(batch.start) : `${formatDay(batch.start)} a ${formatDay(batch.end)}`;
}

/** The cycle of the active strategy: how much is planned and approved, per format and per pillar. */
function CycleSummary({ strategy, frequency, cycle }: { strategy: ContentStrategy; frequency: PostingFrequency; cycle: ContentHistoryEntry[] }) {
  const total = cycle.length;
  const perCycle = weeklyTotal(frequency) * CYCLE_WEEKS;
  const approved = cycle.filter((item) => isApproved(item.status)).length;
  const percent = perCycle > 0 ? Math.min(100, Math.round((total / perCycle) * 100)) : 0;
  return (
    <section className="card" aria-labelledby="cycle-title">
      <div className="card-header">
        <div>
          <div className="eyebrow">CICLO DA ESTRATÉGIA ATIVA</div>
          <h2 id="cycle-title" className="strategy-section-title">
            Versão {strategy.version}
            {strategy.periodStart && strategy.periodEnd && ` · ${formatDay(strategy.periodStart)} a ${formatDay(strategy.periodEnd)}`}
          </h2>
        </div>
      </div>
      <div className="cycle-overview">
        <div className="cycle-total">
          <div className="cycle-total-value">
            {total}
            <span className="stat-of"> de {perCycle}</span>
          </div>
          <div className="hint">{total === 0 ? 'Nenhum conteúdo planejado neste ciclo ainda.' : 'conteúdos planejados neste ciclo'}</div>
          <div className="progress" aria-hidden>
            <span style={{ width: `${percent}%` }} />
          </div>
          <div className="cycle-breakdown">
            <span>
              <strong>{approved}</strong> aprovados
            </span>
            <span>
              <strong>{total - approved}</strong> em produção
            </span>
          </div>
          <ul className="format-tally">
            {CONTENT_FORMATS.map((format) => {
              const Icon = FORMAT_ICONS[format];
              const weekly = frequency[FORMAT_FREQUENCY_KEY[format]];
              return (
                <li key={format} className={format}>
                  <Icon size={14} aria-hidden />
                  <span>{CONTENT_FORMAT_LABELS[format]}</span>
                  <strong>
                    {cycle.filter((item) => item.format === format).length}/{weekly * CYCLE_WEEKS}
                  </strong>
                  <span className="hint">{weekly}/semana</span>
                </li>
              );
            })}
          </ul>
        </div>
        <div>
          <div className="label">Execução por pilar</div>
          <PillarExecution pillars={strategy.pillars} cycle={cycle} />
        </div>
      </div>
    </section>
  );
}
