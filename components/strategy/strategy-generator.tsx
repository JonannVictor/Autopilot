'use client';

import { AlertTriangle, Check, Loader2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { STRATEGY_STAGES, type StrategyStage } from '@/lib/strategy/constants';
import { runStrategyGeneration } from './strategy-client';

type Step =
  | { name: 'idle'; message?: string }
  | { name: 'running'; stage: StrategyStage }
  | { name: 'error'; message: string; incompleteBrand?: boolean };

const STAGE_LABELS: Record<StrategyStage, string> = {
  preparing: 'Lendo o Brand Brain',
  planning: 'Planejando a estratégia',
  validating: 'Revisando as recomendações',
  saving: 'Salvando o rascunho',
};

export type StrategyGeneratorProps = {
  /** Brand Brain has what the strategy needs (what the company does and for whom). */
  ready: boolean;
  /** Labels of the blocking gaps (when not ready). */
  missing: string[];
  /** Labels of the gaps that would improve the strategy. */
  recommended: string[];
  hasDraft: boolean;
  hasActive: boolean;
};

/**
 * "Gerar estratégia com IA" on /strategy. The generated strategy is saved as a
 * draft by the endpoint; the page then re-renders with it for review. Nothing
 * becomes active before the user activates the draft.
 */
export function StrategyGenerator({ ready, missing, recommended, hasDraft, hasActive }: StrategyGeneratorProps) {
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
      const outcome = await runStrategyGeneration({
        signal: controller.signal,
        onStage: (stage) => setStep({ name: 'running', stage }),
      });
      if (controller.signal.aborted) return;
      if (outcome.type === 'error') {
        setStep({ name: 'error', message: outcome.message, incompleteBrand: outcome.incompleteBrand });
        return;
      }
      setStep({ name: 'idle', message: `Rascunho da versão ${outcome.version} pronto. Revise e ative quando estiver de acordo.` });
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

  const title = hasActive || hasDraft ? 'Gerar nova versão com IA' : 'Gerar estratégia com IA';
  return (
    <section className={`card ai-card${hasActive || hasDraft ? ' compact' : ''}`} aria-labelledby="strategy-generate-title">
      {step.name === 'idle' && step.message && (
        <div className="alert success" role="status">
          ✓ {step.message}
        </div>
      )}
      {step.name === 'error' && (
        <div className="alert error" role="alert">
          <AlertTriangle size={14} aria-hidden /> {step.message}{' '}
          {step.incompleteBrand && (
            <Link className="link" href="/brand">
              Completar o Brand Brain
            </Link>
          )}
        </div>
      )}
      <div className="ai-card-main">
        <span className="ai-icon" aria-hidden>
          <Sparkles size={18} />
        </span>
        <div className="ai-card-body">
          <h2 id="strategy-generate-title">{title}</h2>
          <p className="hint">
            O Autopilot lê o Brand Brain e propõe objetivo, pilares de conteúdo, temas e o papel de cada formato para as
            próximas 4 semanas. A proposta fica como rascunho até você revisar e ativar.
          </p>
          {hasDraft && <p className="hint">Gerar de novo substitui o rascunho atual (ele fica no histórico).</p>}
          {ready && recommended.length > 0 && (
            <p className="hint">
              Dica: preencher {recommended.join(', ')} no{' '}
              <Link className="link" href="/brand">
                Brand Brain
              </Link>{' '}
              deixa a estratégia mais específica.
            </p>
          )}
        </div>
        <div className="ai-card-actions">
          <button type="button" className="btn primary" onClick={generate} disabled={!ready}>
            <Sparkles size={16} aria-hidden /> {step.name === 'error' ? 'Tentar novamente' : title}
          </button>
        </div>
      </div>

      {!ready && (
        <div className="alert info" role="note">
          Para gerar a estratégia, complete no Brand Brain: {missing.join(', ')}.{' '}
          <Link className="link" href="/brand">
            Ir para Minha marca
          </Link>
        </div>
      )}
    </section>
  );
}

function ProgressCard({ stage, onCancel }: { stage: StrategyStage; onCancel: () => void }) {
  const current = STRATEGY_STAGES.indexOf(stage);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <section className="card ai-card" aria-labelledby="strategy-progress-title" aria-busy="true">
      <div className="ai-card-main">
        <span className="ai-icon spinning" aria-hidden>
          <Loader2 size={18} />
        </span>
        <div className="ai-card-body">
          <h2 id="strategy-progress-title">Montando sua estratégia…</h2>
          <p className="hint">Isso costuma levar menos de um minuto · {seconds}s</p>
        </div>
      </div>
      <ol className="stage-list" aria-live="polite">
        {STRATEGY_STAGES.map((name, index) => {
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
