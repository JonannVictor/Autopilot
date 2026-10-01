'use client';

import { AlertTriangle, Check, Loader2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { formatDay } from '@/components/strategy/strategy-view';
import { CONTENT_STAGES, type ContentStage } from '@/lib/content/constants';
import { runContentGeneration } from './content-client';

type Step =
  | { name: 'idle' }
  | { name: 'done'; message: string; warnings: string[] }
  | { name: 'running'; stage: ContentStage }
  | { name: 'error'; message: string; code?: string };

const STAGE_LABELS: Record<ContentStage, string> = {
  preparing: 'Lendo a estratégia, a frequência e o histórico',
  writing: 'Escrevendo os conteúdos',
  validating: 'Conferindo com o Brand Brain',
  saving: 'Salvando os rascunhos',
};

/** Where the user fixes what blocks a generation. */
const FIX_LINKS: Record<string, { href: string; label: string }> = {
  no_strategy: { href: '/strategy', label: 'Ir para Estratégia' },
  cycle_complete: { href: '/strategy', label: 'Ir para Estratégia' },
  incomplete_brand: { href: '/brand', label: 'Completar o Brand Brain' },
};

export type ContentGeneratorProps = {
  /** Why a generation cannot run now (null: ready). */
  blocked: { code: string; message: string } | null;
  /** The week the next generation plans, and how many pieces of each format. */
  next: { start: string; end: string; posts: number; stories: number; reels: number } | null;
};

/**
 * "Gerar próxima semana" on /content. The endpoint plans the next week of the
 * active strategy and saves the pieces as drafts; the page then re-renders
 * with them. Nothing is approved or published.
 */
export function ContentGenerator({ blocked, next }: ContentGeneratorProps) {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ name: 'idle' });
  const abort = useRef<AbortController | null>(null);

  // Leaving the page cancels a running generation (the endpoint then saves nothing).
  useEffect(() => () => abort.current?.abort(), []);

  async function generate() {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setStep({ name: 'running', stage: 'preparing' });
    try {
      const outcome = await runContentGeneration({ signal: controller.signal, onStage: (stage) => setStep({ name: 'running', stage }) });
      if (controller.signal.aborted) return;
      if (outcome.type === 'error') {
        setStep({ name: 'error', message: outcome.message, code: outcome.code });
        return;
      }
      const message =
        outcome.created === outcome.planned
          ? `${outcome.created} rascunhos criados. Revise, edite e aprove quando estiver de acordo.`
          : `${outcome.created} de ${outcome.planned} rascunhos criados. Revise os avisos abaixo.`;
      setStep({ name: 'done', message, warnings: outcome.warnings });
      router.refresh();
    } catch {
      if (!controller.signal.aborted) setStep({ name: 'error', message: 'A conexão foi interrompida durante a geração.' });
    }
  }

  function cancel() {
    abort.current?.abort();
    setStep({ name: 'idle' });
  }

  if (step.name === 'running') return <ProgressCard stage={step.stage} onCancel={cancel} />;

  const errorLink = step.name === 'error' && step.code ? FIX_LINKS[step.code] : undefined;
  const blockedLink = blocked ? FIX_LINKS[blocked.code] : undefined;
  return (
    <section className="card ai-card compact" aria-labelledby="content-generate-title">
      {step.name === 'done' && (
        <div className="alert success" role="status">
          ✓ {step.message}
          {step.warnings.length > 0 && (
            <ul className="plain-list">
              {step.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {step.name === 'error' && (
        <div className="alert error" role="alert">
          <AlertTriangle size={14} aria-hidden /> {step.message}{' '}
          {errorLink && (
            <Link className="link" href={errorLink.href}>
              {errorLink.label}
            </Link>
          )}
        </div>
      )}
      <div className="ai-card-main">
        <span className="ai-icon" aria-hidden>
          <Sparkles size={18} />
        </span>
        <div className="ai-card-body">
          <h2 id="content-generate-title">Gerar conteúdos da próxima semana</h2>
          {next && !blocked ? (
            <p className="hint">
              Próxima geração: <strong>{formatDay(next.start)}</strong> a <strong>{formatDay(next.end)}</strong> · {next.posts} posts,{' '}
              {next.stories} stories e {next.reels} reels (
              <Link className="link" href="/settings">
                alterar frequência
              </Link>
              ).
            </p>
          ) : null}
          <p className="hint">
            O Autopilot distribui os formatos pela frequência configurada e os pilares pelos percentuais da estratégia ativa,
            evita repetir o que já existe e escreve cada conteúdo a partir do Brand Brain. Tudo nasce como rascunho.
          </p>
        </div>
        <div className="ai-card-actions">
          <button type="button" className="btn primary" onClick={generate} disabled={Boolean(blocked)}>
            <Sparkles size={16} aria-hidden /> {step.name === 'error' ? 'Tentar novamente' : 'Gerar próxima semana'}
          </button>
        </div>
      </div>

      {blocked && (
        <div className="alert info" role="note">
          {blocked.message}{' '}
          {blockedLink && (
            <Link className="link" href={blockedLink.href}>
              {blockedLink.label}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

function ProgressCard({ stage, onCancel }: { stage: ContentStage; onCancel: () => void }) {
  const current = CONTENT_STAGES.indexOf(stage);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <section className="card ai-card" aria-labelledby="content-progress-title" aria-busy="true">
      <div className="ai-card-main">
        <span className="ai-icon spinning" aria-hidden>
          <Loader2 size={20} />
        </span>
        <div className="ai-card-body">
          <h2 id="content-progress-title">Escrevendo a semana de conteúdos…</h2>
          <p className="hint">Isso costuma levar de 30 segundos a 2 minutos · {seconds}s</p>
        </div>
      </div>
      <ol className="stage-list" aria-live="polite">
        {CONTENT_STAGES.map((name, index) => {
          const state = index < current ? 'done' : index === current ? 'active' : 'todo';
          return (
            <li key={name} className={`stage ${state}`} aria-current={state === 'active' ? 'step' : undefined}>
              <span className="stage-mark" aria-hidden>
                {state === 'done' ? <Check size={14} /> : state === 'active' ? <Loader2 size={14} /> : null}
              </span>
              {STAGE_LABELS[name]}
              {state === 'active' && '…'}
            </li>
          );
        })}
      </ol>
      <div className="cta">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </section>
  );
}
