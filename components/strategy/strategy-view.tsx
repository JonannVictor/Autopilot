import { STRATEGY_FORMATS, type ContentStrategy, type StrategyFormat } from '@/lib/strategy/types';

export const FORMAT_LABELS: Record<StrategyFormat, string> = { post: 'Posts (feed)', story: 'Stories', reel: 'Reels' };

export const FREQUENCY_KEY = { post: 'posts', story: 'stories', reel: 'reels' } as const satisfies Record<StrategyFormat, string>;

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

/** Read-only strategy (the active one, or a draft for members). */
export function StrategyView({ strategy }: { strategy: ContentStrategy }) {
  return (
    <div className="strategy">
      <div>
        <div className="label">Objetivo</div>
        <h2 className="strategy-objective">{strategy.objective}</h2>
        <StrategyMeta strategy={strategy} />
        {strategy.summary && <p className="strategy-summary">{strategy.summary}</p>}
      </div>

      <div>
        <h3 className="strategy-heading">Pilares de conteúdo</h3>
        <ol className="pillar-list">
          {strategy.pillars.map((pillar) => (
            <li key={pillar.name} className="pillar">
              <div className="pillar-head">
                <strong>{pillar.name}</strong>
                <span className="pillar-share">{pillar.percentage}%</span>
              </div>
              <div className="progress" aria-hidden>
                <span style={{ width: `${pillar.percentage}%` }} />
              </div>
              {pillar.description && <p className="pillar-description">{pillar.description}</p>}
              {pillar.topics.length > 0 && (
                <ul className="plain-list pillar-topics">
                  {pillar.topics.map((topic) => (
                    <li key={topic}>{topic}</li>
                  ))}
                </ul>
              )}
              {pillar.services.length > 0 && (
                <div className="pillar-services">
                  <span className="label">Serviços:</span>
                  {pillar.services.map((service) => (
                    <span className="pill" key={service}>
                      {service}
                    </span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      </div>

      <div>
        <h3 className="strategy-heading">Formatos</h3>
        <div className="format-grid">
          {STRATEGY_FORMATS.map((format) => (
            <div key={format} className="format-card">
              <div className="format-head">
                <strong>{FORMAT_LABELS[format]}</strong>
                <span className="hint">
                  {strategy.frequency[FREQUENCY_KEY[format]]}/semana · {strategy.formats[format].share}%
                </span>
              </div>
              {strategy.formats[format].purpose && <p>{strategy.formats[format].purpose}</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
