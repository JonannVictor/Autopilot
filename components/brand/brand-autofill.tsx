'use client';

import { AlertTriangle, Check, Loader2, PencilLine, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Field } from '@/components/auth/form-parts';
import { ANALYSIS_NOTES_MAX, ANALYSIS_STAGES, type AnalysisStage } from '@/lib/brand/analysis-constants';
import type { BrandAnalysisField } from '@/lib/brand/analysis';
import type { BrandSuggestion } from '@/lib/brand/extraction/schema';
import { runAnalysis, type AnalysisValues } from './analysis-client';
import { FlowSteps } from './flow-steps';
import { SuggestionReview } from './suggestion-review';

type Step =
  | { name: 'choice'; message?: string }
  | { name: 'input'; fieldErrors?: Partial<Record<BrandAnalysisField, string>> }
  | { name: 'analyzing'; stage: AnalysisStage }
  | { name: 'review'; suggestion: BrandSuggestion }
  | { name: 'error'; message: string };

const STAGE_LABELS: Record<AnalysisStage, string> = {
  preparing: 'Preparando análise',
  researching: 'Analisando sua empresa',
  extracting: 'Extraindo informações',
  building: 'Montando o Brand Brain',
  finalizing: 'Finalizando',
};

const EMPTY_VALUES: AnalysisValues = { website: '', instagram: '', notes: '' };

/**
 * "Preencher com IA" on /brand. Owns the flow; the manual Brand Brain (children)
 * stays mounted underneath and is only hidden while an analysis is shown, so
 * the manual mode keeps working and nothing typed there is lost.
 */
export function BrandAutofill({ children }: { children: ReactNode }) {
  const [step, setStep] = useState<Step>({ name: 'choice' });
  const [values, setValues] = useState<AnalysisValues>(EMPTY_VALUES);
  const abort = useRef<AbortController | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const focusMode = step.name === 'analyzing' || step.name === 'review' || step.name === 'error';

  // Leaving the page aborts a running analysis.
  useEffect(() => () => abort.current?.abort(), []);

  // Every step change (and the confirmation after saving) starts at the top of the flow.
  const scrollKey = step.name === 'choice' ? (step.message ?? '') : step.name;
  useEffect(() => {
    if (scrollKey) top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [scrollKey]);

  async function analyze(next: AnalysisValues) {
    setValues(next);
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setStep({ name: 'analyzing', stage: 'preparing' });
    try {
      const outcome = await runAnalysis(next, {
        signal: controller.signal,
        onStage: (stage) => setStep({ name: 'analyzing', stage }),
      });
      if (controller.signal.aborted) return;
      if (outcome.type === 'result') setStep({ name: 'review', suggestion: outcome.suggestion });
      else if (outcome.type === 'invalid') setStep({ name: 'input', fieldErrors: outcome.fieldErrors });
      else setStep({ name: 'error', message: outcome.message });
    } catch {
      if (!controller.signal.aborted) {
        setStep({ name: 'error', message: 'A conexão foi interrompida durante a análise.' });
      }
    }
  }

  function cancelAnalysis() {
    abort.current?.abort();
    setStep({ name: 'input' });
  }

  function goManual() {
    setStep({ name: 'choice' });
    // After the manual form is visible again.
    requestAnimationFrame(() =>
      document.getElementById('brand-brain-form')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
    );
  }

  return (
    <div ref={top} className="autofill">
      {step.name === 'choice' && <ChoiceCard message={step.message} onAi={() => setStep({ name: 'input' })} onManual={goManual} />}
      {step.name === 'input' && (
        <InputCard
          initial={values}
          fieldErrors={step.fieldErrors}
          onSubmit={analyze}
          onCancel={() => setStep({ name: 'choice' })}
        />
      )}
      {step.name === 'analyzing' && <ProgressCard stage={step.stage} website={values.website} onCancel={cancelAnalysis} />}
      {step.name === 'error' && (
        <ErrorCard message={step.message} onRetry={() => analyze(values)} onEdit={() => setStep({ name: 'input' })} onManual={goManual} />
      )}
      {step.name === 'review' && (
        <SuggestionReview
          suggestion={step.suggestion}
          onBack={() => setStep({ name: 'input' })}
          onDiscard={() => setStep({ name: 'choice' })}
          onApproved={(message) => {
            setValues(EMPTY_VALUES);
            setStep({ name: 'choice', message });
          }}
        />
      )}
      <div hidden={focusMode} className="brand-manual">
        {children}
      </div>
    </div>
  );
}

function ChoiceCard({ message, onAi, onManual }: { message?: string; onAi: () => void; onManual: () => void }) {
  return (
    <section className="card ai-card feature" aria-labelledby="autofill-title">
      {message && (
        <div className="alert success" role="status">
          ✓ {message}
        </div>
      )}
      <div className="ai-card-main">
        <span className="ai-icon" aria-hidden>
          <Sparkles size={20} />
        </span>
        <div className="ai-card-body">
          <h2 id="autofill-title">Preencher com IA</h2>
          <p className="hint">Deixe o Autopilot analisar sua empresa e preencher seu perfil automaticamente.</p>
          <p className="hint">Você revisa cada sugestão, com a origem de cada informação, antes de qualquer coisa ser salva.</p>
        </div>
      </div>
      <FlowSteps current={-1} />
      <div className="autofill-options">
        <button type="button" className="btn primary" onClick={onAi}>
          <Sparkles size={16} aria-hidden /> Preencher com IA
        </button>
        <button type="button" className="btn" onClick={onManual}>
          <PencilLine size={16} aria-hidden /> Preencher manualmente
        </button>
      </div>
    </section>
  );
}

function InputCard({
  initial,
  fieldErrors = {},
  onSubmit,
  onCancel,
}: {
  initial: AnalysisValues;
  fieldErrors?: Partial<Record<BrandAnalysisField, string>>;
  onSubmit: (values: AnalysisValues) => void;
  onCancel: () => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [websiteError, setWebsiteError] = useState<string | undefined>();

  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>(fieldErrors.website || fieldErrors.instagram || fieldErrors.notes ? '[aria-invalid="true"]' : 'input')?.focus();
  }, [fieldErrors]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const read = (key: string) => (typeof data.get(key) === 'string' ? (data.get(key) as string) : '');
    const next = { website: read('website').trim(), instagram: read('instagram').trim(), notes: read('notes').trim() };
    if (!next.website) {
      setWebsiteError('Informe o site da empresa.');
      return;
    }
    onSubmit(next);
  }

  return (
    <section className="card ai-card feature" aria-labelledby="autofill-input-title">
      <FlowSteps current={0} />
      <div className="ai-card-main">
        <span className="ai-icon" aria-hidden>
          <Sparkles size={20} />
        </span>
        <div className="ai-card-body">
          <h2 id="autofill-input-title">Analisar minha empresa</h2>
          <p className="hint">
            Só o site é obrigatório. O Autopilot lê as páginas públicas e monta uma sugestão — nada é salvo antes da sua
            aprovação.
          </p>
        </div>
      </div>
      <form ref={formRef} id="brand-analysis-form" onSubmit={submit} noValidate>
        <Field
          name="website"
          idPrefix="analysis"
          label="Site da empresa"
          type="url"
          inputMode="url"
          autoComplete="url"
          required
          maxLength={2048}
          placeholder="https://suaempresa.com.br"
          defaultValue={initial.website}
          error={websiteError ?? fieldErrors.website}
          onChange={() => setWebsiteError(undefined)}
        />
        <Field
          name="instagram"
          idPrefix="analysis"
          label="Instagram (opcional)"
          maxLength={200}
          placeholder="@suaempresa"
          defaultValue={initial.instagram}
          error={fieldErrors.instagram}
        />
        <Field
          name="notes"
          idPrefix="analysis"
          label="Informações adicionais (opcional)"
          multiline
          maxLength={ANALYSIS_NOTES_MAX}
          placeholder="Conte qualquer coisa importante sobre sua empresa que você gostaria que o Autopilot soubesse."
          defaultValue={initial.notes}
          error={fieldErrors.notes}
        />
        <div className="cta">
          <button className="btn primary">
            <Sparkles size={16} aria-hidden /> Analisar minha empresa
          </button>
          <button type="button" className="btn ghost" onClick={onCancel}>
            Voltar
          </button>
        </div>
      </form>
    </section>
  );
}

function ProgressCard({ stage, website, onCancel }: { stage: AnalysisStage; website: string; onCancel: () => void }) {
  const current = ANALYSIS_STAGES.indexOf(stage);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <section className="card ai-card feature" aria-labelledby="autofill-progress-title" aria-busy="true">
      <FlowSteps current={1} />
      <div className="ai-card-main">
        <span className="ai-icon spinning" aria-hidden>
          <Loader2 size={20} />
        </span>
        <div className="ai-card-body">
          <h2 id="autofill-progress-title">Analisando sua empresa…</h2>
          <p className="hint">
            Lendo <span className="mono">{website}</span>. Isso costuma levar menos de um minuto · {seconds}s
          </p>
        </div>
      </div>
      <ol className="stage-list" aria-live="polite">
        {ANALYSIS_STAGES.map((name, index) => {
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
          Cancelar análise
        </button>
      </div>
    </section>
  );
}

function ErrorCard({
  message,
  onRetry,
  onEdit,
  onManual,
}: {
  message: string;
  onRetry: () => void;
  onEdit: () => void;
  onManual: () => void;
}) {
  return (
    <section className="card ai-card feature" role="alert" aria-labelledby="autofill-error-title">
      <div className="ai-card-main">
        <span className="ai-icon error" aria-hidden>
          <AlertTriangle size={20} />
        </span>
        <div className="ai-card-body">
          <h2 id="autofill-error-title">Não conseguimos analisar sua empresa.</h2>
          <p className="hint">{message}</p>
          <p className="hint">Nada foi alterado no seu Brand Brain.</p>
        </div>
      </div>
      <div className="cta">
        <button type="button" className="btn primary" onClick={onRetry}>
          Tentar novamente
        </button>
        <button type="button" className="btn" onClick={onEdit}>
          Alterar site ou informações
        </button>
        <button type="button" className="btn ghost" onClick={onManual}>
          <PencilLine size={16} aria-hidden /> Preencher manualmente
        </button>
      </div>
    </section>
  );
}
