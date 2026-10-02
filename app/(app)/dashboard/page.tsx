import { ArrowRight, BrainCircuit, CalendarDays, ChevronRight, Gauge, Layers, ListChecks, Repeat, Sparkles, Target, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { LinkPending } from '@/components/app/link-pending';
import { formatPlannedDate, STATUS_LABELS } from '@/components/content/labels';
import { formatDay } from '@/components/strategy/strategy-view';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { PillarExecution, pillarStyle, Stat, StrategyDistribution } from '@/components/ui/visuals';
import { GAP_LABELS } from '@/lib/brand/context';
import { getBrandContext } from '@/lib/brand/server';
import { CONTENT_FORMAT_LABELS } from '@/lib/content/constants';
import { listContentItems } from '@/lib/content/repository';
import { isApproved } from '@/lib/content/review';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { ROLE_LABELS } from '@/lib/organization/roles';
import { weeklyTotal } from '@/lib/settings/frequency';
import { STRATEGY_PERIOD_DAYS } from '@/lib/strategy/constants';
import { localDate } from '@/lib/strategy/engine';
import { getCurrentStrategy } from '@/lib/strategy/server';
import { createClient } from '@/lib/supabase/server';

const CYCLE_WEEKS = STRATEGY_PERIOD_DAYS / 7;
const FORMAT_LABEL: Record<string, string> = { ...CONTENT_FORMAT_LABELS, carousel: 'Carrossel' };

type Step = { icon: LucideIcon; title: string; description: string; href: string };

export default async function Dashboard() {
  const { organization, role } = await requireCurrentOrganization();
  const [brand, strategy, items] = await Promise.all([
    getBrandContext(),
    getCurrentStrategy(),
    createClient().then((supabase) => listContentItems(supabase, organization.id)),
  ]);
  const today = localDate(new Date());
  // The frequency configured in /settings: what the Content Engine plans with.
  const frequency = brand.settings.postingFrequency;
  const perCycle = weeklyTotal(frequency) * CYCLE_WEEKS;
  // Same rule as the Content Engine's cycle: this strategy's pieces, rejected ones excluded.
  const cycle = strategy ? items.filter((item) => item.strategyId === strategy.id && item.status !== 'rejected') : [];
  const cycleApproved = cycle.filter((item) => isApproved(item.status)).length;
  const toReview = items.filter((item) => item.status === 'draft' || item.status === 'review').length;
  const approved = items.filter((item) => isApproved(item.status)).length;
  const upcoming = items.filter((item) => item.plannedDate && item.plannedDate >= today && item.status !== 'rejected').slice(0, 5);
  const pillarIndex = (name: string | null) => strategy?.pillars.findIndex((pillar) => pillar.name === name) ?? -1;
  const cycleOver = Boolean(strategy?.periodEnd && strategy.periodEnd < today);
  const details = [organization.segment, organization.city, ROLE_LABELS[role]].filter(Boolean).join(' · ');
  const { score, missing } = brand.completeness;

  // Only actions the product already offers, in the order that unblocks the next one.
  const steps: Step[] = [];
  if (score < 100) {
    steps.push({
      icon: BrainCircuit,
      title: 'Completar o Brand Brain',
      description: `${score}% preenchido · falta ${missing.slice(0, 3).map((gap) => GAP_LABELS[gap].toLowerCase()).join(', ')}${missing.length > 3 ? '…' : ''}`,
      href: '/brand',
    });
  }
  if (!strategy) {
    steps.push({ icon: Target, title: 'Criar a estratégia', description: 'Objetivo, pilares e temas a partir do Brand Brain.', href: '/strategy' });
  } else if (cycleOver) {
    steps.push({ icon: Target, title: 'Gerar a próxima estratégia', description: `O ciclo atual terminou em ${formatDay(strategy.periodEnd ?? '')}.`, href: '/strategy' });
  }
  if (toReview > 0) {
    steps.push({
      icon: ListChecks,
      title: `Revisar ${toReview} ${toReview === 1 ? 'rascunho' : 'rascunhos'}`,
      description: 'Edite, regenere ou aprove antes de publicar.',
      href: '/content?status=review',
    });
  }
  if (strategy && !cycleOver && cycle.length < perCycle) {
    steps.push({ icon: Sparkles, title: 'Gerar os próximos conteúdos', description: `${cycle.length} de ${perCycle} conteúdos do ciclo planejados.`, href: '/content' });
  }
  steps.push({
    icon: CalendarDays,
    title: 'Ver o calendário',
    description: upcoming[0] ? `Próximo: ${upcoming[0].title}` : 'Os conteúdos planejados por dia.',
    href: '/calendar',
  });

  return (
    <main className="main">
      <PageHeader
        eyebrow="Autopilot Brain"
        title={`Olá, ${organization.name}`}
        description={strategy ? 'Seu marketing está funcionando no automático.' : 'Falta pouco para o Autopilot começar a trabalhar pela sua marca.'}
        actions={
          strategy ? (
            <span className="badge tone-success">
              <span className="dot" aria-hidden /> Estratégia ativa
            </span>
          ) : (
            <span className="badge tone-warning">
              <span className="dot" aria-hidden /> Configuração pendente
            </span>
          )
        }
      >
        <div className="page-header-meta">{details}</div>
      </PageHeader>

      <section className="page-section" aria-labelledby="summary-title">
        <h2 id="summary-title" className="section-title">
          Resumo
        </h2>
        <div className="stat-grid">
          <Stat icon={Layers} label="Conteúdos" value={items.length} meta={`${approved} aprovados · ${toReview} para revisar`} />
          <Stat
            icon={Gauge}
            label="Produção do ciclo"
            value={
              strategy ? (
                <>
                  {cycle.length}
                  <span className="stat-of">/{perCycle}</span>
                </>
              ) : (
                '—'
              )
            }
            meta={strategy ? `${cycleApproved} aprovados no ciclo` : 'Sem estratégia ativa'}
          >
            {strategy && (
              <div className="progress" aria-hidden>
                <span style={{ width: `${perCycle > 0 ? Math.min(100, Math.round((cycle.length / perCycle) * 100)) : 0}%` }} />
              </div>
            )}
          </Stat>
          <Stat
            icon={Target}
            label="Estratégia"
            value={strategy ? `Versão ${strategy.version}` : 'Nenhuma'}
            meta={
              strategy?.periodStart && strategy.periodEnd
                ? `${formatDay(strategy.periodStart)} a ${formatDay(strategy.periodEnd)}`
                : strategy
                  ? `${strategy.pillars.length} pilares`
                  : 'Crie a primeira estratégia'
            }
          />
          <Stat
            icon={Repeat}
            label="Frequência"
            value={
              <>
                {weeklyTotal(frequency)}
                <span className="stat-of">/semana</span>
              </>
            }
            meta={`${frequency.posts} ${frequency.posts === 1 ? 'post' : 'posts'} · ${frequency.stories} ${frequency.stories === 1 ? 'story' : 'stories'} · ${frequency.reels} ${frequency.reels === 1 ? 'reel' : 'reels'}`}
          />
        </div>
      </section>

      <div className="dash-grid">
        <div className="dash-column">
          <section className="card" aria-labelledby="strategy-title">
            <div className="card-header">
              <h2 id="strategy-title" className="section-title">
                Estratégia ativa
              </h2>
              {strategy && (
                <Link className="link-arrow" href="/strategy">
                  Ver estratégia <ArrowRight size={14} aria-hidden />
                  <LinkPending />
                </Link>
              )}
            </div>
            {strategy ? (
              <div className="dash-strategy">
                <div>
                  <div className="label">Objetivo</div>
                  <p className="dash-objective">{strategy.objective}</p>
                </div>
                {strategy.summary && (
                  <div>
                    <div className="label">Posicionamento</div>
                    <p className="clamp-3 muted-text">{strategy.summary}</p>
                  </div>
                )}
                <div>
                  <div className="label">Pilares</div>
                  <StrategyDistribution pillars={strategy.pillars} />
                </div>
              </div>
            ) : (
              <EmptyState
                icon={Target}
                title="Nenhuma estratégia ativa ainda"
                action={
                  <Link className="btn primary" href="/strategy">
                    <Sparkles size={16} aria-hidden /> Criar estratégia
                    <LinkPending />
                  </Link>
                }
              >
                O Autopilot monta objetivo, pilares e temas a partir do seu Brand Brain.
              </EmptyState>
            )}
          </section>

          {strategy && (
            <section className="card" aria-labelledby="cycle-title">
              <div className="card-header">
                <h2 id="cycle-title" className="section-title">
                  Execução do ciclo
                </h2>
                <Link className="link-arrow" href="/content">
                  Ver conteúdos <ArrowRight size={14} aria-hidden />
                  <LinkPending />
                </Link>
              </div>
              <div className="cycle-overview">
                <div className="cycle-total">
                  <div className="cycle-total-value">
                    {cycle.length}
                    <span className="stat-of"> de {perCycle}</span>
                  </div>
                  <div className="hint">conteúdos planejados no ciclo</div>
                  <div className="progress" aria-hidden>
                    <span style={{ width: `${perCycle > 0 ? Math.min(100, Math.round((cycle.length / perCycle) * 100)) : 0}%` }} />
                  </div>
                  <div className="cycle-breakdown">
                    <span>
                      <strong>{cycleApproved}</strong> aprovados
                    </span>
                    <span>
                      <strong>{cycle.length - cycleApproved}</strong> em produção
                    </span>
                  </div>
                </div>
                <div>
                  <div className="label">Por pilar</div>
                  <PillarExecution pillars={strategy.pillars} cycle={cycle} />
                </div>
              </div>
            </section>
          )}
        </div>

        <div className="dash-column">
          <section className="card" aria-labelledby="steps-title">
            <div className="card-header">
              <h2 id="steps-title" className="section-title">
                Próximos passos
              </h2>
            </div>
            <ul className="step-list">
              {steps.map(({ icon: Icon, title, description, href }) => (
                <li key={title}>
                  <Link className="step" href={href}>
                    <span className="step-icon" aria-hidden>
                      <Icon size={16} />
                    </span>
                    <span className="step-text">
                      <strong>{title}</strong>
                      <span>{description}</span>
                    </span>
                    <ChevronRight size={16} className="step-chevron" aria-hidden />
                    <LinkPending />
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section className="card" aria-labelledby="upcoming-title">
            <div className="card-header">
              <h2 id="upcoming-title" className="section-title">
                Próximos conteúdos
              </h2>
              {upcoming.length > 0 && (
                <Link className="link-arrow" href="/calendar">
                  Calendário <ArrowRight size={14} aria-hidden />
                  <LinkPending />
                </Link>
              )}
            </div>
            {upcoming.length === 0 ? (
              <EmptyState icon={CalendarDays} title="Nada planejado a partir de hoje">
                {strategy ? 'Gere a próxima semana de conteúdos a partir da estratégia ativa.' : 'Os conteúdos seguem a estratégia ativa: crie e ative uma estratégia primeiro.'}
              </EmptyState>
            ) : (
              <ul className="upcoming-list">
                {upcoming.map((item) => (
                  <li key={item.id}>
                    <Link className="upcoming-item" href={`/content#content-${item.id}`}>
                      <span className="upcoming-date">{item.plannedDate && formatPlannedDate(item.plannedDate)}</span>
                      <span className="upcoming-main">
                        <span className="upcoming-title">{item.title}</span>
                        <span className="upcoming-meta">
                          <span className={`format-badge ${item.format}`}>{FORMAT_LABEL[item.format] ?? item.format}</span>
                          {item.pillar && (
                            <span className="pillar-dot" style={pillarStyle(pillarIndex(item.pillar))}>
                              {item.pillar}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className={`pill status-${item.status}`}>{STATUS_LABELS[item.status]}</span>
                      <LinkPending />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
