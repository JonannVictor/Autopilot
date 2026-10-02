import { BrainCircuit, History, Target } from 'lucide-react';
import Link from 'next/link';
import { LinkPending } from '@/components/app/link-pending';
import { StrategyDraftForm } from '@/components/strategy/strategy-draft-form';
import { StrategyGenerator } from '@/components/strategy/strategy-generator';
import { formatDateTime, StrategyView, StrategyWarnings } from '@/components/strategy/strategy-view';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { GAP_LABELS } from '@/lib/brand/context';
import { listServices } from '@/lib/brand/repository';
import { getBrandContext } from '@/lib/brand/server';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { canManageStrategy } from '@/lib/organization/roles';
import { strategyReadiness } from '@/lib/strategy/readiness';
import { listStrategies } from '@/lib/strategy/repository';
import { createClient } from '@/lib/supabase/server';

export default async function StrategyPage() {
  // Organization and role come from the server-side membership, never from the URL.
  const { organization, role } = await requireCurrentOrganization();
  const canManage = canManageStrategy(role);
  const supabase = await createClient();

  const [strategies, services, context] = await Promise.all([
    listStrategies(supabase, organization.id),
    listServices(supabase, organization.id, { activeOnly: true }),
    getBrandContext(),
  ]);
  const active = strategies.find((strategy) => strategy.status === 'active') ?? null;
  const draft = strategies.find((strategy) => strategy.status === 'draft') ?? null;
  const history = strategies.filter((strategy) => strategy.status === 'archived');
  const readiness = strategyReadiness(context);

  return (
    <main className="main">
      <PageHeader eyebrow="Strategy Engine" title="Estratégia" description="O plano que o Autopilot segue para criar seus conteúdos." />

      <div className="page-stack">
        {canManage ? (
          <StrategyGenerator
            ready={readiness.ready}
            missing={readiness.missing.map((gap) => GAP_LABELS[gap])}
            recommended={readiness.recommended.map((gap) => GAP_LABELS[gap])}
            hasDraft={Boolean(draft)}
            hasActive={Boolean(active)}
          />
        ) : (
          <div className="alert info" role="note">
            Você pode consultar a estratégia, mas somente proprietários e administradores podem gerá-la, editá-la e ativá-la.
          </div>
        )}

        {draft && (
          <section className="card plan-card draft" aria-labelledby="draft-title">
            <div className="plan-card-head">
              <div className="eyebrow">RASCUNHO EM REVISÃO</div>
              <h2 id="draft-title" className="strategy-section-title">
                Nova estratégia proposta
              </h2>
            </div>
            {canManage ? (
              <StrategyDraftForm
                draft={draft}
                activeServices={services.map((service) => service.name)}
                activeVersion={active?.version ?? null}
              />
            ) : (
              <>
                <StrategyWarnings warnings={draft.generation?.warnings ?? []} />
                <StrategyView strategy={draft} />
              </>
            )}
          </section>
        )}

        <section className="card plan-card" aria-labelledby="active-title">
          <div className="plan-card-head">
            <div className="eyebrow">ESTRATÉGIA ATIVA</div>
            {active && (
              <h2 id="active-title" className="sr-only">
                Estratégia ativa
              </h2>
            )}
          </div>
          {active ? (
            <StrategyView strategy={active} />
          ) : (
            <EmptyState
              as="h2"
              id="active-title"
              icon={Target}
              title="Nenhuma estratégia ativa"
              action={
                !readiness.ready && (
                  <Link className="btn" href="/brand">
                    <BrainCircuit size={16} aria-hidden /> Completar o Brand Brain
                    <LinkPending />
                  </Link>
                )
              }
            >
              {canManage
                ? draft
                  ? 'Revise o rascunho acima e ative-o para o Autopilot começar a segui-lo.'
                  : 'Gere a primeira estratégia a partir do Brand Brain.'
                : 'Um proprietário ou administrador ainda não ativou uma estratégia.'}
            </EmptyState>
          )}
        </section>

        {history.length > 0 && (
          <details className="card disclosure">
            <summary>
              <History size={16} aria-hidden /> Histórico de versões ({history.length})
            </summary>
            <ol className="version-list">
              {history.map((strategy) => (
                <li key={strategy.id}>
                  <details>
                    <summary>
                      <strong>Versão {strategy.version}</strong> · {strategy.objective}{' '}
                      <span className="hint">· {formatDateTime(strategy.createdAt)}</span>
                    </summary>
                    <StrategyView strategy={strategy} />
                  </details>
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </main>
  );
}
