'use client';

import { ArrowLeft, ArrowRight, Check, Database, Sparkles } from 'lucide-react';
import { Fragment, useActionState, useEffect, useRef, useState } from 'react';
import { approveBrandSuggestion } from '@/app/(app)/brand/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { initialFormState } from '@/lib/auth/form-state';
import type { BrandSuggestion, Suggested, SuggestedItem, SuggestedText, SuggestionSource } from '@/lib/brand/extraction/schema';
import { BRAND_LIMITS } from '@/lib/brand/limits';
import { OBJECTIVE_SUGGESTIONS } from '@/lib/brand/types';
import { LogoField } from './brand-brain-form';
import { ColorListInput } from './color-list-input';
import { FlowSteps } from './flow-steps';
import { ListInput } from './list-input';
import { useSubmitWithoutReset } from './use-submit';

/** Same threshold as the server validation (lib/brand/extraction/validate.ts). */
const LOW_CONFIDENCE = 0.5;
const ID = 'ai';

function priceInputValue(price: number | null): string {
  return price === null ? '' : price.toFixed(2).replace('.', ',');
}

function quote(evidence: string): string {
  return evidence.length > 160 ? `${evidence.slice(0, 157)}…` : evidence;
}

/** Where a value came from. Inferred values are never shown as facts. */
function SourceNote({ suggested, required }: { suggested: Suggested<string | null>; required?: boolean }) {
  if (!suggested.value) {
    return (
      <p className="source-note missing">
        Não encontramos essa informação.{required ? ' Preencha antes de salvar.' : ' Preencha se quiser.'}
      </p>
    );
  }
  const low = suggested.confidence < LOW_CONFIDENCE;
  return (
    <p className={`source-note ${suggested.source}`}>
      {suggested.source === 'website' && (
        <>
          Encontrado no site{suggested.evidence && <q>{quote(suggested.evidence)}</q>}
        </>
      )}
      {suggested.source === 'user' && 'Informado por você.'}
      {suggested.source === 'existing' && 'Já cadastrado no seu Brand Brain.'}
      {suggested.source === 'inferred' && (
        <>
          <Sparkles size={12} aria-hidden /> Essa informação foi sugerida pela IA.
        </>
      )}
      {low && suggested.source !== 'existing' && <strong className="low"> Confiança baixa — confirme.</strong>}
    </p>
  );
}

function ListNote({ items }: { items: SuggestedItem[] }) {
  const groups: [string, SuggestedItem[]][] = [
    ['Encontrados no site', items.filter((item) => item.source === 'website')],
    ['Informados por você', items.filter((item) => item.source === 'user')],
    ['Sugeridos pela IA', items.filter((item) => item.source === 'inferred')],
    ['Já cadastrados', items.filter((item) => item.source === 'existing')],
  ];
  const visible = groups.filter(([, group]) => group.length > 0);
  if (visible.length === 0) return <p className="source-note missing">Nada encontrado. Adicione se quiser.</p>;
  return (
    <p className="source-note">
      {visible.map(([label, group]) => (
        <span key={label} className="list-note">
          {label === 'Sugeridos pela IA' && <Sparkles size={12} aria-hidden />} {label}: {group.map((item) => item.value).join(', ')}.
        </span>
      ))}
    </p>
  );
}

const SOURCE_LABEL: Record<SuggestionSource, string> = {
  website: 'Encontrado no site',
  user: 'Informado por você',
  inferred: 'Sugerido pela IA',
  existing: 'Já cadastrado',
};

type Choice = 'suggestion' | 'current';

/** Side-by-side choice between the saved value and the suggestion; the field below holds the chosen one. */
function ValueChoice({
  label,
  suggested,
  choice,
  onChoose,
}: {
  label: string;
  suggested: SuggestedText & { value: string; previous: string };
  choice: Choice;
  onChoose: (choice: Choice) => void;
}) {
  const options: { id: Choice; title: string; icon: React.ReactNode; tag: React.ReactNode; text: string }[] = [
    {
      id: 'current',
      title: 'Valor atual',
      icon: <Database size={13} aria-hidden />,
      tag: <span className="source-note existing">Salvo no Brand Brain</span>,
      text: suggested.previous,
    },
    {
      id: 'suggestion',
      title: 'Sugestão encontrada',
      icon: <Sparkles size={13} aria-hidden />,
      tag: (
        <span className={`source-note ${suggested.source}`}>
          {suggested.source === 'inferred' && <Sparkles size={12} aria-hidden />} {SOURCE_LABEL[suggested.source]}
        </span>
      ),
      text: suggested.value,
    },
  ];
  return (
    <div className="value-choice" role="group" aria-label={`${label}: escolha o valor`}>
      {options.map((option, index) => {
        const selected = choice === option.id;
        return (
          <Fragment key={option.id}>
            {index > 0 && (
              <span className="value-choice-arrow" aria-hidden>
                <ArrowRight size={16} />
              </span>
            )}
          <button
            type="button"
            className={`value-option ${option.id}${selected ? ' selected' : ''}`}
            aria-pressed={selected}
            onClick={() => onChoose(option.id)}
          >
            <span className="value-option-head">
              <span className="value-option-title">
                {option.icon} {option.title}
              </span>
              {selected ? (
                <span className="value-option-state">
                  <Check size={13} aria-hidden /> Em uso
                </span>
              ) : (
                <span className="value-option-state idle">Usar este</span>
              )}
            </span>
            <span className="value-option-text">{option.text}</span>
            {option.tag}
          </button>
          </Fragment>
        );
      })}
    </div>
  );
}

/**
 * A text field prefilled with a suggestion. When it would replace a saved value,
 * both are shown side by side and the user picks which one goes into the field.
 */
function SuggestedField({
  name,
  label,
  suggested,
  max,
  multiline,
  required,
  error,
  placeholder,
  hint,
}: {
  name: string;
  label: string;
  suggested: SuggestedText;
  max: number;
  multiline?: boolean;
  required?: boolean;
  error?: string;
  placeholder?: string;
  hint?: string;
}) {
  const [choice, setChoice] = useState<Choice>('suggestion');
  const value = choice === 'current' ? (suggested.previous ?? '') : (suggested.value ?? '');
  const field = (fieldLabel: string) => (
    <Field
      key={choice}
      name={name}
      idPrefix={ID}
      label={fieldLabel}
      multiline={multiline}
      required={required}
      maxLength={max}
      placeholder={placeholder}
      defaultValue={value}
      error={error}
    />
  );

  if (suggested.value && suggested.previous) {
    const compared = { ...suggested, value: suggested.value, previous: suggested.previous };
    return (
      <fieldset className="suggested-field compare">
        <legend className="field-label">
          {label}
          <span className="compare-badge">Difere do valor atual</span>
        </legend>
        {hint && <p className="hint compare-hint">{hint}</p>}
        <ValueChoice label={label} suggested={compared} choice={choice} onChoose={setChoice} />
        {field('Valor que será salvo (pode editar)')}
        {choice === 'suggestion' ? (
          <SourceNote suggested={suggested} required={required} />
        ) : (
          <p className="source-note existing">Valor atual mantido.</p>
        )}
      </fieldset>
    );
  }

  return (
    <div className="suggested-field">
      {field(label)}
      {hint && <p className="hint field-hint">{hint}</p>}
      <SourceNote suggested={suggested} required={required} />
    </div>
  );
}

export function SuggestionReview({
  suggestion,
  onBack,
  onDiscard,
  onApproved,
}: {
  suggestion: BrandSuggestion;
  onBack: () => void;
  onDiscard: () => void;
  onApproved: (message: string) => void;
}) {
  const [state, dispatch, pending] = useActionState(approveBrandSuggestion, initialFormState);
  const onSubmit = useSubmitWithoutReset(dispatch);
  const formRef = useRef<HTMLFormElement>(null);
  const errors = state.fieldErrors ?? {};
  const { company, brand, services, visualIdentity, sources, warnings } = suggestion;

  // The suggestion only lives in this page until approved.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const approved = useRef(false);
  useEffect(() => {
    if (state.message && !approved.current) {
      approved.current = true;
      onApproved(state.message);
    } else if (state.fieldErrors) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [state, onApproved]);

  const [leaveAction, setLeaveAction] = useState<(() => void) | null>(null);
  function confirmLeave(action: () => void) {
    setLeaveAction(() => action);
  }

  const pagesRead = sources.website.pagesRead.length;

  return (
    <form
      ref={formRef}
      id="brand-suggestion-form"
      action={dispatch}
      onSubmit={onSubmit}
      className="brand-form suggestion-review"
      noValidate
    >
      <section className="card ai-card feature review-head">
        <FlowSteps current={2} />
        <div className="eyebrow">
          <Sparkles size={14} aria-hidden /> SUGESTÃO DA IA · NÃO SALVA AINDA
        </div>
        <h2>Encontramos estas informações sobre sua empresa</h2>
        <p className="hint">
          Gerado a partir das informações públicas encontradas e dos dados fornecidos por você. Revise antes de salvar.
        </p>
        <ul className="review-sources">
          <li>
            Site: <span className="mono">{sources.website.url}</span> — {pagesRead} {pagesRead === 1 ? 'página lida' : 'páginas lidas'}
          </li>
          {sources.instagram && <li>Instagram: @{sources.instagram.handle} — conteúdo não acessado</li>}
          {sources.userNotes && <li>Suas informações adicionais</li>}
        </ul>
        {warnings.length > 0 && (
          <div className="alert info" role="note">
            <ul className="plain-list">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="source-legend hint">
          Cada campo mostra a origem: <span className="source-note website">encontrado no site</span>,{' '}
          <span className="source-note user">informado por você</span>,{' '}
          <span className="source-note inferred">sugerido pela IA</span> ou{' '}
          <span className="source-note existing">já cadastrado</span>. Tudo pode ser editado.
        </p>
      </section>

      <section className="card form-section">
        <h2>Empresa</h2>
        <div className="form-grid">
          <SuggestedField name="name" label="Nome da empresa" suggested={company.name} max={120} required error={errors.name} />
          <SuggestedField
            name="segment"
            label="Segmento"
            suggested={company.segment}
            max={120}
            required
            placeholder="Ex.: Agência de marketing digital"
            hint="O ramo da empresa em poucas palavras. Os serviços ficam na seção Serviços."
            error={errors.segment}
          />
          <SuggestedField name="city" label="Cidade" suggested={company.city} max={120} required error={errors.city} />
        </div>
        <SuggestedField
          name="description"
          label="Descrição"
          suggested={company.description}
          max={1000}
          multiline
          required
          error={errors.description}
        />
      </section>

      <section className="card form-section">
        <h2>Público</h2>
        <SuggestedField
          name="audience"
          label="Público-alvo"
          suggested={brand.audience}
          max={BRAND_LIMITS.audience}
          multiline
          error={errors.audience}
        />
        <SuggestedField
          name="persona_name"
          label="Persona"
          suggested={brand.persona.name}
          max={BRAND_LIMITS.personaName}
          placeholder="Ex.: Ana, dona de clínica"
          error={errors.persona_name}
        />
        <SuggestedField
          name="persona_description"
          label="Quem é a persona"
          suggested={brand.persona.description}
          max={BRAND_LIMITS.personaDescription}
          multiline
          error={errors.persona_description}
        />
        <div className="form-grid two">
          <div>
            <ListInput
              name="persona_pains"
              idPrefix={ID}
              label="Dores"
              initial={brand.persona.pains.map((item) => item.value)}
              limit={BRAND_LIMITS.personaItems}
              placeholder="Uma dor por vez"
              error={errors.persona_pains}
            />
            <ListNote items={brand.persona.pains} />
          </div>
          <div>
            <ListInput
              name="persona_desires"
              idPrefix={ID}
              label="Desejos"
              initial={brand.persona.desires.map((item) => item.value)}
              limit={BRAND_LIMITS.personaItems}
              placeholder="Um desejo por vez"
              error={errors.persona_desires}
            />
            <ListNote items={brand.persona.desires} />
          </div>
        </div>
      </section>

      <section className="card form-section">
        <h2>Posicionamento</h2>
        <SuggestedField
          name="tone_of_voice"
          label="Tom de voz"
          suggested={brand.toneOfVoice}
          max={BRAND_LIMITS.toneOfVoice}
          multiline
          error={errors.tone_of_voice}
        />
        <ListInput
          name="differentials"
          idPrefix={ID}
          label="Diferenciais"
          initial={brand.differentials.map((item) => item.value)}
          limit={BRAND_LIMITS.differentials}
          placeholder="Digite um diferencial e pressione Enter"
          error={errors.differentials}
        />
        <ListNote items={brand.differentials} />
        <SuggestedField
          name="brand_context"
          label="Contexto da marca"
          suggested={brand.context}
          max={BRAND_LIMITS.context}
          multiline
          error={errors.brand_context}
        />
        <ListInput
          name="forbidden_words"
          idPrefix={ID}
          label="Palavras e assuntos proibidos"
          hint="Separe por vírgula"
          initial={brand.forbiddenWords.map((item) => item.value)}
          limit={BRAND_LIMITS.forbiddenWords}
          splitOnComma
          error={errors.forbidden_words}
        />
      </section>

      <section className="card form-section">
        <h2>Objetivos</h2>
        <ListInput
          name="objectives"
          idPrefix={ID}
          label="Objetivos sugeridos"
          initial={brand.objectives.map((item) => item.value)}
          limit={BRAND_LIMITS.objectives}
          placeholder="Digite um objetivo e pressione Enter"
          suggestions={OBJECTIVE_SUGGESTIONS}
          error={errors.objectives}
        />
        <ListNote items={brand.objectives} />
      </section>

      <section className="card form-section">
        <h2>Serviços</h2>
        <p className="hint">
          Só aparecem serviços que o site ou você mencionaram. Desmarque o que não quiser cadastrar; os marcados serão
          criados como ativos.
        </p>
        {services.length === 0 ? (
          <div className="empty">Nenhum serviço encontrado. Você pode cadastrá-los depois, em Serviços.</div>
        ) : (
          <ul className="service-list">
            {services.map((service, index) => (
              <li className="service-item suggestion-service" key={`${index}:${service.name}`}>
                <label className="checkbox">
                  <input
                    type="checkbox"
                    name="service_include"
                    value={index}
                    defaultChecked={!service.alreadyRegistered && service.confidence >= LOW_CONFIDENCE}
                  />
                  Incluir este serviço
                  {service.alreadyRegistered && <span className="badge off">Já cadastrado</span>}
                </label>
                <div className="form-grid two">
                  <Field
                    name="service_name"
                    idPrefix={`${ID}-s${index}`}
                    label="Nome"
                    maxLength={BRAND_LIMITS.serviceName}
                    defaultValue={service.name}
                    error={errors[`service_${index}_name`]}
                  />
                  <Field
                    name="service_price"
                    idPrefix={`${ID}-s${index}`}
                    label="Preço (opcional)"
                    inputMode="decimal"
                    maxLength={20}
                    placeholder="Não encontrado no site"
                    defaultValue={priceInputValue(service.price)}
                    error={errors[`service_${index}_price`]}
                  />
                </div>
                <Field
                  name="service_description"
                  idPrefix={`${ID}-s${index}`}
                  label="Descrição (opcional)"
                  multiline
                  maxLength={BRAND_LIMITS.serviceDescription}
                  defaultValue={service.description ?? ''}
                  error={errors[`service_${index}_description`]}
                />
                <p className={`source-note ${service.source}`}>
                  {service.source === 'website' ? 'Encontrado no site' : 'Informado por você'}
                  {service.evidence && <q>{quote(service.evidence)}</q>}
                  {service.price === null && ' · Preço não encontrado: deixe vazio ou informe.'}
                  {service.confidence < LOW_CONFIDENCE && <strong className="low"> Confiança baixa — confirme.</strong>}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card form-section">
        <h2>Identidade visual</h2>
        <ColorListInput idPrefix={ID} initial={visualIdentity.colors.map(({ hex, name }) => ({ hex, name }))} error={errors.colors} />
        {visualIdentity.colors.some((color) => color.source !== 'existing') && (
          <p className="source-note inferred">
            <Sparkles size={12} aria-hidden /> Cores encontradas no código do site; a IA não sabe quais são as oficiais da
            marca. Remova as que não forem.
          </p>
        )}
        <LogoField idPrefix={ID} initial={visualIdentity.logoUrl.value ?? ''} error={errors.logo_url} />
        {visualIdentity.logoUrl.source === 'website' && visualIdentity.logoUrl.value ? (
          <p className="source-note website">Imagem encontrada no site como possível logo. Confira se é o logo da marca.</p>
        ) : (
          <SourceNote suggested={visualIdentity.logoUrl} />
        )}
      </section>

      <div className="save-bar" role="region" aria-label="Aprovar Brand Brain">
        <div className="save-status" aria-live="polite">
          {pending ? (
            <span>Salvando…</span>
          ) : state.error ? (
            <FormAlert state={{ error: state.error }} />
          ) : (
            <span className="hint">Nada foi salvo ainda. Revise e aprove.</span>
          )}
        </div>
        <div className="save-actions">
          <button type="button" className="btn ghost" disabled={pending} onClick={() => confirmLeave(onDiscard)}>
            Descartar
          </button>
          <button type="button" className="btn" disabled={pending} onClick={() => confirmLeave(onBack)}>
            <ArrowLeft size={16} aria-hidden /> Revisar novamente
          </button>
          <button className="btn primary" disabled={pending}>
            <Check size={16} aria-hidden /> {pending ? 'Salvando…' : 'Aprovar e salvar'}
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={leaveAction !== null}
        title="Sair da revisão?"
        message="A sugestão da IA será descartada e nada será salvo."
        confirmLabel="Sair da revisão"
        tone="danger"
        onCancel={() => setLeaveAction(null)}
        onConfirm={() => {
          const action = leaveAction;
          setLeaveAction(null);
          action?.();
        }}
      />
    </form>
  );
}
