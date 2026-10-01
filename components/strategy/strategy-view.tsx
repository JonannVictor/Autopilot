import { ChevronDown } from 'lucide-react';
import { FORMAT_ICONS, pillarStyle, StrategyDistribution } from '@/components/ui/visuals';
import { STRATEGY_FORMATS, type ContentStrategy, type StrategyFormat } from '@/lib/strategy/types';

export const FORMAT_LABELS: Record<StrategyFormat, string> = { post: 'Posts (feed)', story: 'Stories', reel: 'Reels' };

export const FREQUENCY_KEY = { post: 'posts', story: 'stories', reel: 'reels' } as const satisfies Record<StrategyFormat, string>;

/** What each format is for in general (the strategy's purpose says what it does in this plan). */
export const FORMAT_GUIDANCE: Record<StrategyFormat, string> = {
  post: 'Posts e carrosséis no feed.',
  story: 'Stories de relacionamento e bastidores.',
  reel: 'Vídeos curtos para alcance.',
};

const STATUS_BADGES: Record<ContentStrategy['status'], { label: string; tone: string }> = {
  active: { label: 'Ativa', tone: 'tone-success' },
  draft: { label: 'Rascunho', tone: 'tone-warning' },
  archived: { label: 'Arquivada', tone: '' },
};

/** "2026-09-29" → "29/09/2026" (date-only values: no time zone shift). */
export function formatDay(value: string): string {
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(date);
}

export function StrategyMeta({ strategy }: { strategy: ContentStrategy }) {
  const { generation } = strategy;
  const parts = [`Versão ${strategy.version}`];
  if (strategy.periodStart && strategy.periodEnd) parts.push(`${formatDay(strategy.periodStart)} a ${formatDay(strategy.periodEnd)}`);
  if (generation) parts.push(`gerada por IA em ${formatDateTime(generation.generatedAt)}`);
  if (generation?.editedAt) parts.push(`editada em ${formatDateTime(generation.editedAt)}`);
  return <p className="hint strategy-meta">{parts.join(' · ')}</p>;
}

export function StrategyWarnings({ warnings }: { warnings: string[] }) {
  if (warnings.length === 0) return null;
  return (
    <div className="alert info" role="note">
      <strong>Observações da IA</strong>
      <ul className="plain-list">
        {warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}

/** Read-only strategy (the active one, a draft for members, or an archived version). */
export function StrategyView({ strategy }: { strategy: ContentStrategy }) {
  const status = STATUS_BADGES[strategy.status];
  const { generation } = strategy;

  return (
    <div className="strategy">
      <div className="plan-hero">
        <div className="label">Objetivo</div>
        <h2 className="strategy-objective">{strategy.objective}</h2>
        {strategy.summary && (
          <>
            <div className="label">Posicionamento</div>
            <p className="strategy-summary">{strategy.summary}</p>
          </>
        )}
        <dl className="plan-facts">
          <div>
            <dt>Status</dt>
            <dd>
              <span className={`badge ${status.tone}`}>
                <span className="dot" aria-hidden /> {status.label}
              </span>
            </dd>
          </div>
          <div>
            <dt>Período</dt>
            <dd>{strategy.periodStart && strategy.periodEnd ? `${formatDay(strategy.periodStart)} a ${formatDay(strategy.periodEnd)}` : '—'}</dd>
          </div>
          <div>
            <dt>Versão</dt>
            <dd>{strategy.version}</dd>
          </div>
          {generation && (
            <div>
              <dt>{generation.editedAt ? 'Editada' : 'Gerada por IA'}</dt>
              <dd>{formatDateTime(generation.editedAt ?? generation.generatedAt)}</dd>
            </div>
          )}
        </dl>
      </div>

      <section className="plan-block" aria-label="Distribuição da estratégia">
        <h3 className="strategy-heading">Distribuição da estratégia</h3>
        <StrategyDistribution pillars={strategy.pillars} />
      </section>

      <section className="plan-block" aria-label="Pilares de conteúdo">
        <h3 className="strategy-heading">Pilares de conteúdo</h3>
        <ol className="pillar-grid">
          {strategy.pillars.map((pillar, index) => {
            const extras = [
              pillar.topics.length > 0 && `${pillar.topics.length} ${pillar.topics.length === 1 ? 'tema' : 'temas'}`,
              pillar.services.length > 0 && `${pillar.services.length} ${pillar.services.length === 1 ? 'serviço' : 'serviços'}`,
            ].filter(Boolean);
            return (
              <li key={pillar.name} className="pillar-card" style={pillarStyle(index)}>
                <div className="pillar-card-head">
                  <span className="pillar-number">{String(index + 1).padStart(2, '0')}</span>
                  <span className="pillar-share">{pillar.percentage}%</span>
                </div>
                <strong className="pillar-name">{pillar.name}</strong>
                <div className="progress" aria-hidden>
                  <span style={{ width: `${pillar.percentage}%` }} />
                </div>
                {pillar.description && <p className="pillar-description">{pillar.description}</p>}
                {extras.length > 0 && (
                  <details className="pillar-more">
                    <summary>
                      {extras.join(' · ')} <ChevronDown size={14} aria-hidden />
                    </summary>
                    {pillar.topics.length > 0 && (
                      <>
                        <div className="label">Temas</div>
                        <ul className="topic-list">
                          {pillar.topics.map((topic) => (
                            <li key={topic}>{topic}</li>
                          ))}
                        </ul>
                      </>
                    )}
                    {pillar.services.length > 0 && (
                      <>
                        <div className="label">Serviços</div>
                        <div className="pillar-services">
                          {pillar.services.map((service) => (
                            <span className="pill" key={service}>
                              {service}
                            </span>
                          ))}
                        </div>
                      </>
                    )}
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section className="plan-block" aria-label="Papel de cada formato">
        <h3 className="strategy-heading">Papel de cada formato</h3>
        <div className="format-grid">
          {STRATEGY_FORMATS.map((format) => {
            const Icon = FORMAT_ICONS[format];
            return (
              <div key={format} className={`format-card ${format}`}>
                <div className="format-head">
                  <span className="format-icon" aria-hidden>
                    <Icon size={16} />
                  </span>
                  <strong>{FORMAT_LABELS[format]}</strong>
                </div>
                <div className="format-frequency">
                  {strategy.frequency[FREQUENCY_KEY[format]]}
                  <span>/semana · {strategy.formats[format].share}% do volume</span>
                </div>
                <div className="label">Função na estratégia</div>
                <p>{strategy.formats[format].purpose || '—'}</p>
                <p className="hint">{FORMAT_GUIDANCE[format]}</p>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
