// Visual building blocks shared by server pages and client components (no
// hooks, no 'use client'): format icons, pillar colors, stat tiles, the
// strategy distribution bar and the per-pillar execution of a cycle.

import { Clapperboard, Image, Layers, Smartphone, type LucideIcon } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';

export const FORMAT_ICONS: Record<string, LucideIcon> = { post: Image, story: Smartphone, reel: Clapperboard, carousel: Layers };

/** Color of the n-th pillar of the strategy (the same order on every screen); neutral outside it. */
export function pillarStyle(index: number): CSSProperties {
  const color = index >= 0 && index < 5 ? `var(--pillar-${index + 1})` : 'var(--subtle)';
  return { '--pillar': color } as CSSProperties;
}

export function Stat({
  icon: Icon,
  label,
  value,
  meta,
  children,
}: {
  icon: LucideIcon;
  label: string;
  value: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="card stat">
      <div className="stat-label">
        <Icon size={15} aria-hidden /> {label}
      </div>
      <div className="stat-value">{value}</div>
      {children}
      {meta && <div className="stat-meta">{meta}</div>}
    </div>
  );
}

type PillarShare = { name: string; percentage: number };

/** Share of each pillar in the strategy: one stacked bar and its legend. */
export function StrategyDistribution({ pillars }: { pillars: PillarShare[] }) {
  return (
    <div className="distribution">
      <div className="distribution-bar" role="img" aria-label={pillars.map((pillar) => `${pillar.name}: ${pillar.percentage}%`).join(', ')}>
        {pillars.map((pillar, index) => (
          <span key={index} style={{ ...pillarStyle(index), flexGrow: Math.max(pillar.percentage, 0) }} />
        ))}
      </div>
      <ul className="distribution-legend">
        {pillars.map((pillar, index) => (
          <li key={index} style={pillarStyle(index)}>
            <span className="swatch" aria-hidden />
            <span className="distribution-name">{pillar.name || `Pilar ${index + 1}`}</span>
            <strong>{pillar.percentage}%</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How the cycle so far follows the strategy: each pillar's share of the planned content vs. its target. */
export function PillarExecution({ pillars, cycle }: { pillars: PillarShare[]; cycle: { pillar: string | null }[] }) {
  const total = cycle.length;
  return (
    <ol className="execution-list">
      {pillars.map((pillar, index) => {
        const done = cycle.filter((item) => item.pillar === pillar.name).length;
        const share = total > 0 ? Math.round((done / total) * 100) : 0;
        return (
          <li key={pillar.name} className="execution-item" style={pillarStyle(index)}>
            <div className="execution-head">
              <span className="execution-name">
                <span className="swatch" aria-hidden />
                {pillar.name}
              </span>
              <span className="execution-value">
                {done} · {share}% <span className="hint">meta {pillar.percentage}%</span>
              </span>
            </div>
            <div className="progress" aria-hidden>
              <span style={{ width: `${share}%` }} />
              <i className="progress-target" style={{ left: `${pillar.percentage}%` }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
