import { CalendarDays, CheckCircle2, Sparkles, Target } from 'lucide-react';
import Link from 'next/link';
import { generateStarterContent } from '@/lib/ai/engine';
import { getBrandContext } from '@/lib/brand/server';
import { requireCurrentOrganization } from '@/lib/organization/current';
import { ROLE_LABELS } from '@/lib/organization/roles';
import { STRATEGY_PERIOD_DAYS } from '@/lib/strategy/constants';
import { getCurrentStrategy } from '@/lib/strategy/server';

export default async function Dashboard() {
  const { organization, role } = await requireCurrentOrganization();
  const [brand, strategy] = await Promise.all([getBrandContext(), getCurrentStrategy()]);
  // Placeholder posts until the Content Engine generates real ones from the active strategy.
  const posts = generateStarterContent(brand);
  const frequency = strategy?.frequency ?? brand.settings.postingFrequency;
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
          <h2>Primeiros conteúdos da estratégia</h2>
          <Link className="btn primary" href="/content">
            <Sparkles size={16} /> Ver conteúdos
          </Link>
        </div>
        <div className="content-grid">
          {posts.map((p, i) => (
            <article className="card post" key={i}>
              <span className="post-type">{p.type}</span>
              <h3>{p.title}</h3>
              <p>{p.caption}</p>
              <span className="pill">{p.reason}</span>
              <div className="cta">
                <button className="btn">
                  <CheckCircle2 size={16} /> Aprovar
                </button>
                <button className="btn">
                  <CalendarDays size={16} /> Agendar
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>
    </main>
  );
}
