import Link from 'next/link';
import { ContentCard } from '@/components/content/content-card';
import { ContentGenerator, type ContentGeneratorProps } from '@/components/content/content-generator';
import { formatDay } from '@/components/strategy/strategy-view';
import { listServices } from '@/lib/brand/repository';
import type { Service } from '@/lib/brand/types';
import { CONTENT_FORMAT_LABELS, CONTENT_FORMATS, FORMAT_FREQUENCY_KEY } from '@/lib/content/constants';
import { cycleItems, planNextBatch } from '@/lib/content/engine';
import { CONTENT_ERROR_MESSAGES } from '@/lib/content/errors';
import { loadContentInputs, type LoadedContentInputs } from '@/lib/content/inputs';
import { listContentItems, listContentVersions, loadPeopleNames, loadVersionSnapshots } from '@/lib/content/repository';
import { isApproved, lastAIVersion, manualEditsSinceAI, type ContentSnapshot, type ContentVersion } from '@/lib/content/review';
import type { ContentItem } from '@/lib/content/types';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { canApproveContent, canWorkOnContentDrafts } from '@/lib/organization/roles';
import { strategyReadiness } from '@/lib/strategy/readiness';
import type { ContentStrategy } from '@/lib/strategy/types';
import type { PostingFrequency } from '@/lib/settings/frequency';
import { createClient } from '@/lib/supabase/server';

type Batch = { key: string; start: string | null; end: string | null; items: ContentItem[] };

/** Review tabs of /content (?status=…). */
const REVIEW_TABS = [
  { key: 'all', label: 'Todos' },
  { key: 'review', label: 'Para revisar' },
  { key: 'approved', label: 'Aprovados' },
] as const;
type ReviewTab = (typeof REVIEW_TABS)[number]['key'];

function inTab(item: ContentItem, tab: ReviewTab): boolean {
  if (tab === 'review') return item.status === 'draft' || item.status === 'review';
  if (tab === 'approved') return isApproved(item.status);
  return true;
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
  const rawTab = (await searchParams).status;
  const tab: ReviewTab = REVIEW_TABS.find((candidate) => candidate.key === rawTab)?.key ?? 'all';
  const supabase = await createClient();

  let inputs: LoadedContentInputs;
  let items: ContentItem[];
  let services: Service[];
  let versions: Map<string, ContentVersion[]>;
  let people: Record<string, string>;
  let aiSnapshots: Map<string, ContentSnapshot>;
  try {
    [inputs, items, services, versions] = await Promise.all([
      loadContentInputs(supabase, organization.id),
      listContentItems(supabase, organization.id),
      listServices(supabase, organization.id),
      listContentVersions(supabase, organization.id),
    ]);
    // What the AI wrote, for pieces people changed afterwards.
    const aiVersionIds = [...versions.values()].filter((list) => manualEditsSinceAI(list).length > 0).map((list) => lastAIVersion(list)?.id ?? '');
    const peopleIds = [...items.map((item) => item.approvedBy), ...[...versions.values()].flat().map((version) => version.createdBy)].filter(
      (id): id is string => Boolean(id),
    );
    const [snapshots, names] = await Promise.all([
      loadVersionSnapshots(supabase, organization.id, aiVersionIds.filter(Boolean)),
      loadPeopleNames(supabase, peopleIds),
    ]);
    aiSnapshots = snapshots;
    people = Object.fromEntries(names);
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

  const strategy = inputs.ok ? inputs.strategy : null;
  const context = inputs.ok || inputs.reason === 'no_strategy' ? inputs.context : null;
  const readiness = context ? strategyReadiness(context) : null;
  const plan = inputs.ok ? planNextBatch(inputs, new Date()) : null;

  let blocked: ContentGeneratorProps['blocked'] = null;
  if (readiness && !readiness.ready) blocked = { code: 'incomplete_brand', message: CONTENT_ERROR_MESSAGES.incomplete_brand };
  else if (!strategy) blocked = { code: 'no_strategy', message: CONTENT_ERROR_MESSAGES.no_strategy };
  else if (!plan) blocked = { code: 'cycle_complete', message: CONTENT_ERROR_MESSAGES.cycle_complete };

  const count = (format: string) => plan?.slots.filter((slot) => slot.format === format).length ?? 0;
  const next = plan ? { start: plan.window.start, end: plan.window.end, posts: count('post'), stories: count('story'), reels: count('reel') } : null;

  const serviceNames = new Map(services.map((service) => [service.id, service.name]));
  const activeServices = services.filter((service) => service.active).map(({ id, name }) => ({ id, name }));
  const strategyPillars = strategy?.pillars.map((pillar) => pillar.name) ?? [];
  const counts: Record<ReviewTab, number> = {
    all: items.length,
    review: items.filter((item) => inTab(item, 'review')).length,
    approved: items.filter((item) => inTab(item, 'approved')).length,
  };
  const shown = items.filter((item) => inTab(item, tab));

  return (
    <main className="main">
      <Header />

      <div className="brand-page content-page">
        {canWork && <ContentGenerator blocked={blocked} next={next} />}

        {strategy && inputs.ok && <CycleSummary strategy={strategy} frequency={inputs.context.settings.postingFrequency} cycle={cycleItems(inputs.history, strategy.id)} />}

        {items.length > 0 && (
          <section className="card review-bar" aria-label="Revisão">
            <nav className="review-tabs" aria-label="Filtrar por status">
              {REVIEW_TABS.map(({ key, label }) => (
                <Link
                  key={key}
                  href={key === 'all' ? '/content' : `/content?status=${key}`}
                  className={`review-tab${key === tab ? ' active' : ''}`}
                  aria-current={key === tab ? 'page' : undefined}
                >
                  {label} <span className="review-count">{counts[key]}</span>
                </Link>
              ))}
            </nav>
            <p className="hint">
              {counts.review === 0
                ? 'Nenhum rascunho aguardando revisão.'
                : canApprove
                  ? `${counts.review} ${counts.review === 1 ? 'rascunho aguarda' : 'rascunhos aguardam'} revisão e aprovação.`
                  : `${counts.review} ${counts.review === 1 ? 'rascunho aguarda' : 'rascunhos aguardam'} revisão. A aprovação é feita por proprietários e administradores.`}{' '}
              Nada é publicado automaticamente.{' '}
              <Link className="link" href="/calendar">
                Ver no calendário
              </Link>
            </p>
          </section>
        )}

        {items.length > 0 && shown.length === 0 && (
          <section className="card">
            <div className="empty">{tab === 'approved' ? 'Nenhum conteúdo aprovado ainda.' : 'Nenhum rascunho para revisar.'}</div>
          </section>
        )}

        {items.length === 0 ? (
          <section className="card">
            <div className="empty">
              <h2 className="strategy-section-title">Nenhum conteúdo ainda</h2>
              <p>
                {strategy
                  ? 'Gere a primeira semana de conteúdos a partir da estratégia ativa.'
                  : 'Os conteúdos seguem a estratégia ativa. Ative uma estratégia para começar.'}
              </p>
              {!strategy && (
                <Link className="link" href="/strategy">
                  Ir para Estratégia
                </Link>
              )}
            </div>
          </section>
        ) : (
          groupByBatch(shown).map((batch) => (
            <section key={batch.key} className="content-batch" aria-label={batchLabel(batch)}>
              <h2 className="strategy-heading">{batchLabel(batch)}</h2>
              <div className="content-list">
                {batch.items.map((item) => {
                  const editable = canWork && item.status === 'draft';
                  const pillars = [...new Set([...strategyPillars, ...(item.pillar ? [item.pillar] : [])])];
                  const cardServices = [...activeServices];
                  if (item.serviceId && !cardServices.some((service) => service.id === item.serviceId)) {
                    cardServices.push({ id: item.serviceId, name: `${serviceNames.get(item.serviceId) ?? 'Serviço'} (inativo)` });
                  }
                  return (
                    <ContentCard
                      key={item.id}
                      item={item}
                      serviceName={item.serviceId ? (serviceNames.get(item.serviceId) ?? null) : null}
                      editable={editable}
                      regenerable={editable && Boolean(strategy) && item.strategyId === strategy?.id && strategyPillars.includes(item.pillar ?? '')}
                      pillars={pillars}
                      services={cardServices}
                      canApprove={canApprove}
                      versions={versions.get(item.id) ?? []}
                      people={people}
                      aiSnapshot={aiSnapshots.get(lastAIVersion(versions.get(item.id) ?? [])?.id ?? '') ?? null}
                    />
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </main>
  );
}

function Header() {
  return (
    <div className="top">
      <div>
        <div className="eyebrow">CONTENT ENGINE</div>
        <h1 className="title">Conteúdos</h1>
        <div className="sub">Revise, edite e aprove o plano de conteúdo da estratégia ativa. Nada é publicado automaticamente.</div>
      </div>
    </div>
  );
}

function batchLabel(batch: Batch): string {
  if (!batch.start || !batch.end) return 'Sem data planejada';
  return batch.start === batch.end ? formatDay(batch.start) : `${formatDay(batch.start)} a ${formatDay(batch.end)}`;
}

/** How the cycle so far follows the strategy: pillar share vs. target, pieces per format. */
function CycleSummary({
  strategy,
  frequency,
  cycle,
}: {
  strategy: ContentStrategy;
  frequency: PostingFrequency;
  cycle: { pillar: string | null; format: string }[];
}) {
  const total = cycle.length;
  return (
    <section className="card" aria-labelledby="cycle-title">
      <div className="eyebrow">CICLO DA ESTRATÉGIA ATIVA</div>
      <h2 id="cycle-title" className="strategy-section-title">
        Versão {strategy.version}
        {strategy.periodStart && strategy.periodEnd && ` · ${formatDay(strategy.periodStart)} a ${formatDay(strategy.periodEnd)}`}
      </h2>
      <p className="hint">
        {total === 0
          ? 'Nenhum conteúdo planejado neste ciclo ainda.'
          : `${total} conteúdos planejados neste ciclo. A distribuição por pilar acompanha os percentuais da estratégia.`}
      </p>
      <ol className="pillar-list compact">
        {strategy.pillars.map((pillar) => {
          const done = cycle.filter((item) => item.pillar === pillar.name).length;
          const share = total > 0 ? Math.round((done / total) * 100) : 0;
          return (
            <li key={pillar.name} className="pillar">
              <div className="pillar-head">
                <strong>{pillar.name}</strong>
                <span className="pillar-share">
                  {done} · {share}% <span className="hint">(meta {pillar.percentage}%)</span>
                </span>
              </div>
              <div className="progress" aria-hidden>
                <span style={{ width: `${share}%` }} />
              </div>
            </li>
          );
        })}
      </ol>
      <div className="content-tags">
        {CONTENT_FORMATS.map((format) => (
          <span className="pill" key={format}>
            {CONTENT_FORMAT_LABELS[format]}: {cycle.filter((item) => item.format === format).length} no ciclo ·{' '}
            {frequency[FORMAT_FREQUENCY_KEY[format]]}/semana configurado
          </span>
        ))}
      </div>
    </section>
  );
}
