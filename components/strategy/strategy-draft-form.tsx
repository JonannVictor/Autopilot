'use client';

import { CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { startTransition, useActionState, useState, type FormEvent } from 'react';
import { discardStrategyDraftAction, saveStrategyDraftAction } from '@/app/(app)/strategy/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { STRATEGY_LIMITS } from '@/lib/strategy/constants';
import { STRATEGY_FORMATS, type ContentStrategy } from '@/lib/strategy/types';
import type { StrategyField } from '@/lib/strategy/validation';
import { FORMAT_ICONS, pillarStyle, StrategyDistribution } from '@/components/ui/visuals';
import { FORMAT_GUIDANCE, FORMAT_LABELS, FREQUENCY_KEY, StrategyMeta, StrategyWarnings } from './strategy-view';

const L = STRATEGY_LIMITS;
export const DRAFT_FORM_ID = 'strategy-draft-form';
export const DISCARD_FORM_ID = 'strategy-discard-form';

type PillarRow = { key: number; name: string; description: string; percentage: string; topics: string; services: string[] };

export type StrategyDraftFormProps = {
  draft: ContentStrategy;
  /** Names of the organization's active services (what a pillar may promote). */
  activeServices: string[];
  /** Version of the strategy that activating this draft replaces. */
  activeVersion: number | null;
};

export function StrategyDraftForm(props: StrategyDraftFormProps) {
  const [state, dispatch, pending] = useActionState<FormState<StrategyField>, FormData>(saveStrategyDraftAction, initialFormState);
  const [discardState, discard, discarding] = useActionState<FormState, FormData>(discardStrategyDraftAction, initialFormState);
  // A new saved version of the draft remounts the fields with the saved values.
  return (
    <DraftFields
      key={`${props.draft.id}|${props.draft.updatedAt}`}
      {...props}
      state={state}
      dispatch={dispatch}
      pending={pending || discarding}
      discardState={discardState}
      discard={discard}
    />
  );
}

function DraftFields({
  draft,
  activeServices,
  activeVersion,
  state,
  dispatch,
  pending,
  discardState,
  discard,
}: StrategyDraftFormProps & {
  state: FormState<StrategyField>;
  dispatch: (formData: FormData) => void;
  pending: boolean;
  discardState: FormState;
  discard: (formData: FormData) => void;
}) {
  const [pillars, setPillars] = useState<PillarRow[]>(() =>
    draft.pillars.map((pillar, index) => ({
      key: index,
      name: pillar.name,
      description: pillar.description,
      percentage: String(pillar.percentage),
      topics: pillar.topics.join('\n'),
      services: pillar.services.filter((service) => activeServices.includes(service)),
    })),
  );
  const [nextKey, setNextKey] = useState(draft.pillars.length);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const errors = state.fieldErrors ?? {};
  const total = pillars.reduce((sum, pillar) => sum + (Number(pillar.percentage) || 0), 0);

  const update = (key: number, patch: Partial<PillarRow>) =>
    setPillars((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  function addPillar() {
    setPillars((rows) => [...rows, { key: nextKey, name: '', description: '', percentage: '', topics: '', services: [] }]);
    setNextKey((key) => key + 1);
  }

  function toggleService(key: number, service: string) {
    setPillars((rows) =>
      rows.map((row) =>
        row.key !== key
          ? row
          : { ...row, services: row.services.includes(service) ? row.services.filter((item) => item !== service) : [...row.services, service] },
      ),
    );
  }

  // Dispatched by hand (keeps what was typed when the server returns errors) and
  // with the clicked button, so "intent" (save/activate) goes along.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const formData = new FormData(event.currentTarget, submitter);
    startTransition(() => dispatch(formData));
  }

  return (
    <div className="strategy-draft">
      <StrategyMeta strategy={draft} />
      <StrategyWarnings warnings={draft.generation?.warnings ?? []} />

      <form id={DRAFT_FORM_ID} action={dispatch} onSubmit={onSubmit} className="brand-form" noValidate>
        <input type="hidden" name="strategy_id" value={draft.id} />

        <Field
          name="objective"
          idPrefix="strategy"
          label="Objetivo"
          required
          maxLength={L.objective}
          defaultValue={draft.objective}
          error={errors.objective}
        />
        <Field
          name="summary"
          idPrefix="strategy"
          label="Posicionamento e raciocínio"
          multiline
          maxLength={L.summary}
          defaultValue={draft.summary}
          error={errors.summary}
        />

        <fieldset className="plain">
          <div className="section-head">
            <div>
              <h3 className="strategy-heading">Pilares de conteúdo</h3>
              <p className="hint">
                De {L.pillars.min} a {L.pillars.max} pilares. Os percentuais somam 100%:{' '}
                <strong className={`badge ${total === 100 ? 'tone-success' : 'tone-warning'}`}>{total}%</strong>
              </p>
            </div>
            <button type="button" className="btn small" onClick={addPillar} disabled={pillars.length >= L.pillars.max}>
              <Plus size={14} aria-hidden /> Adicionar pilar
            </button>
          </div>
          {errors.pillars && (
            <p className="field-error" role="alert">
              {errors.pillars}
            </p>
          )}
          <StrategyDistribution pillars={pillars.map((pillar) => ({ name: pillar.name, percentage: Number(pillar.percentage) || 0 }))} />

          <ol className="pillar-edit-list">
            {pillars.map((pillar, index) => (
              <li key={pillar.key} className="pillar-edit" style={pillarStyle(index)}>
                <div className="pillar-row">
                  <span className="pillar-number" aria-hidden>
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <div className="field">
                    <label htmlFor={`pillar-name-${pillar.key}`}>Pilar {index + 1}</label>
                    <input
                      id={`pillar-name-${pillar.key}`}
                      name="pillar_name"
                      required
                      maxLength={L.pillarName}
                      value={pillar.name}
                      onChange={(event) => update(pillar.key, { name: event.target.value })}
                    />
                  </div>
                  <div className="field percent-field">
                    <label htmlFor={`pillar-percentage-${pillar.key}`}>%</label>
                    <input
                      id={`pillar-percentage-${pillar.key}`}
                      name="pillar_percentage"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={100}
                      required
                      value={pillar.percentage}
                      onChange={(event) => update(pillar.key, { percentage: event.target.value })}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn icon ghost"
                    onClick={() => setPillars((rows) => rows.filter((row) => row.key !== pillar.key))}
                    disabled={pillars.length <= L.pillars.min}
                    aria-label={`Remover pilar ${index + 1}`}
                    title="Remover pilar"
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </div>
                <div className="field">
                  <label htmlFor={`pillar-description-${pillar.key}`}>Descrição</label>
                  <textarea
                    id={`pillar-description-${pillar.key}`}
                    name="pillar_description"
                    maxLength={L.pillarDescription}
                    value={pillar.description}
                    onChange={(event) => update(pillar.key, { description: event.target.value })}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`pillar-topics-${pillar.key}`}>Ideias de temas (uma por linha, até {L.topics.items})</label>
                  <textarea
                    id={`pillar-topics-${pillar.key}`}
                    name="pillar_topics"
                    value={pillar.topics}
                    onChange={(event) => update(pillar.key, { topics: event.target.value })}
                  />
                </div>
                <input type="hidden" name="pillar_services" value={JSON.stringify(pillar.services)} />
                {activeServices.length > 0 && (
                  <div className="pillar-services" role="group" aria-label={`Serviços do pilar ${index + 1}`}>
                    <span className="label">Serviços que o pilar divulga:</span>
                    {activeServices.map((service) => {
                      const on = pillar.services.includes(service);
                      return (
                        <button
                          type="button"
                          key={service}
                          className={`pill suggestion${on ? ' on' : ''}`}
                          aria-pressed={on}
                          onClick={() => toggleService(pillar.key, service)}
                        >
                          {on ? '✓ ' : ''}
                          {service}
                        </button>
                      );
                    })}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </fieldset>

        <fieldset className="plain">
          <div>
            <h3 className="strategy-heading">Papel de cada formato</h3>
            <p className="hint">O volume semanal vem das configurações da organização.</p>
          </div>
          {errors.formats && (
            <p className="field-error" role="alert">
              {errors.formats}
            </p>
          )}
          <div className="format-grid">
            {STRATEGY_FORMATS.map((format) => {
              const Icon = FORMAT_ICONS[format];
              return (
                <div className={`format-card ${format}`} key={format}>
                  <div className="format-head">
                    <span className="format-icon" aria-hidden>
                      <Icon size={16} />
                    </span>
                    <strong>{FORMAT_LABELS[format]}</strong>
                  </div>
                  <div className="format-frequency">
                    {draft.frequency[FREQUENCY_KEY[format]]}
                    <span>/semana · {draft.formats[format].share}% do volume</span>
                  </div>
                  <div className="field">
                    <label htmlFor={`format-${format}`}>Função na estratégia</label>
                    <textarea
                      id={`format-${format}`}
                      name={`format_${format}_purpose`}
                      maxLength={L.formatPurpose}
                      defaultValue={draft.formats[format].purpose}
                    />
                  </div>
                  <p className="hint">{FORMAT_GUIDANCE[format]}</p>
                </div>
              );
            })}
          </div>
        </fieldset>
      </form>

      {/* Separate form (forms cannot nest); its button lives in the save bar below. */}
      <form id={DISCARD_FORM_ID} action={discard} hidden>
        <input type="hidden" name="strategy_id" value={draft.id} />
      </form>

      <div className="save-bar">
        <div className="save-status" aria-live="polite">
          <FormAlert state={discardState.error ? discardState : state} />
          {!state.error && !state.message && !discardState.error && (
            <span className="hint">
              {activeVersion
                ? `Ao ativar, esta versão substitui a estratégia ativa (versão ${activeVersion}), que vai para o histórico.`
                : 'Ao ativar, o Autopilot passa a seguir esta estratégia.'}
            </span>
          )}
        </div>
        <div className="save-actions">
          <button type="button" className="btn ghost danger" disabled={pending} onClick={() => setConfirmingDiscard(true)}>
            Descartar
          </button>
          <button type="submit" form={DRAFT_FORM_ID} name="intent" value="save" className="btn" disabled={pending}>
            Salvar rascunho
          </button>
          <button type="submit" form={DRAFT_FORM_ID} name="intent" value="activate" className="btn primary" disabled={pending}>
            <CheckCircle2 size={16} aria-hidden /> Ativar estratégia
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={confirmingDiscard}
        title="Descartar este rascunho?"
        message="Ele fica apenas no histórico."
        confirmLabel="Descartar"
        tone="danger"
        pending={pending}
        onCancel={() => setConfirmingDiscard(false)}
        onConfirm={() => {
          setConfirmingDiscard(false);
          (document.getElementById(DISCARD_FORM_ID) as HTMLFormElement | null)?.requestSubmit();
        }}
      />
    </div>
  );
}
