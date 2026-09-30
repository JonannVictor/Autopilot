import { Sparkles, Target } from 'lucide-react';
import Link from 'next/link';
import { formatPlannedDate, STATUS_LABELS } from '@/components/content/labels';
import { getBrandContext } from '@/lib/brand/server';
import { CONTENT_FORMAT_LABELS } from '@/lib/content/constants';
import { listContentItems } from '@/lib/content/repository';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { ROLE_LABELS } from '@/lib/organization/roles';
import { STRATEGY_PERIOD_DAYS } from '@/lib/strategy/constants';
import { getCurrentStrategy } from '@/lib/strategy/server';
import { createClient } from '@/lib/supabase/server';

export default async function Dashboard() {
  const { organization, role } = await requireCurrentOrganization();
  const [brand, strategy, items] = await Promise.all([
    getBrandContext(),
    getCurrentStrategy(),
    createClient().then((supabase) => listContentItems(supabase, organization.id, { limit: 50 })),
  ]);
  // The frequency configured in /settings: what the Content Engine plans with.
  const frequency = brand.settings.postingFrequency;
  const upcoming = items.filter((item) => item.status === 'draft').slice(0, 3);
  const perCycle = (frequency.posts + frequency.stories + frequency.reels) * (STRATEGY_PERIOD_DAYS / 7);
  const details = [organization.segment, organization.city, ROLE_LABELS[role]].filter(Boolean).join(' · ');

  return (
    <main className="main">
      <header className="top">
        <div>
          <div className="eyebrow">AUTOPILOT BRAIN</div>
          <h1 className="title">Olá, {organization.name} 👋</h1>
          <div className="sub">Seu marketing começa a funcionar no automático.</div>
          <div className="label" style={{ marginTop: 6 }}>
            {details}
          </div>
        </div>
        <div className="status">● Autopilot ativo</div>
      </header>

      <div className="grid">
        <div className="card">
          <div className="label">Conteúdos por ciclo ({STRATEGY_PERIOD_DAYS / 7} semanas)</div>
          <div className="metric">{perCycle}</div>
        </div>
        <div className="card">
          <div className="label">Posts / semana</div>
          <div className="metric">{frequency.posts}</div>
        </div>
        <div className="card">
          <div className="label">Stories / semana</div>
          <div className="metric">{frequency.stories}</div>
        </div>
        <div className="card">
          <div className="label">Reels / semana</div>
          <div className="metric">{frequency.reels}</div>
        </div>
      </div>

      <section className="section">
        <div className="card">
          <div className="label">Estratégia atual</div>
          {strategy ? (
            <>
              <h2>{strategy.objective}</h2>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {strategy.pillars.map((pillar) => (
                  <span className="pill" key={pillar.name}>
                    {pillar.name} · {pillar.percentage}%
                  </span>
                ))}
              </div>
              <div className="cta">
                <Link className="btn" href="/strategy">
                  <Target size={16} /> Ver estratégia
                </Link>
              </div>
            </>
          ) : (
            <>
              <h2>Nenhuma estratégia ativa ainda</h2>
              <p className="hint">O Autopilot monta objetivo, pilares e temas a partir do seu Brand Brain.</p>
              <div className="cta">
                <Link className="btn primary" href="/strategy">
                  <Sparkles size={16} /> Criar estratégia
                </Link>
              </div>
            </>
          )}
        </div>
      </section>

      <section className="section">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>Próximos rascunhos</h2>
          <Link className="btn primary" href="/content">
            <Sparkles size={16} /> Ver conteúdos
          </Link>
        </div>
        {upcoming.length === 0 ? (
          <div className="card">
            <p className="hint">
              {strategy
                ? 'Nenhum rascunho ainda. Gere a primeira semana de conteúdos a partir da estratégia ativa.'
                : 'Os conteúdos seguem a estratégia ativa: crie e ative uma estratégia primeiro.'}
            </p>
          </div>
        ) : (
          <div className="content-grid">
            {upcoming.map((item) => (
              <article className="card post" key={item.id}>
                <span className="post-type">
                  {CONTENT_FORMAT_LABELS[item.format as keyof typeof CONTENT_FORMAT_LABELS] ?? item.format}
                  {item.plannedDate && ` · ${formatPlannedDate(item.plannedDate)}`}
                </span>
                <h3>{item.title}</h3>
                {item.concept && <p>{item.concept}</p>}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {item.pillar && <span className="pill">{item.pillar}</span>}
                  <span className="pill">{STATUS_LABELS[item.status]}</span>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
