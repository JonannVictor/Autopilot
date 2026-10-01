'use client';

import { ImageOff } from 'lucide-react';
import { useActionState, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { saveBrandBrain } from '@/app/(app)/brand/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { BRAND_LIMITS } from '@/lib/brand/limits';
import { OBJECTIVE_SUGGESTIONS, type BrandProfile } from '@/lib/brand/types';
import { isHttpsUrl } from '@/lib/brand/url';
import type { BrandBrainField } from '@/lib/brand/validation';
import { ColorListInput } from './color-list-input';
import { ListInput } from './list-input';
import { useSubmitWithoutReset } from './use-submit';

export type BrandBrainFormProps = {
  organization: { name: string; segment: string; city: string; description: string };
  profile: BrandProfile;
  canEdit: boolean;
  /** Changes whenever the saved data changes: remounts the fields with the new values. */
  version: string;
};

function serialize(form: HTMLFormElement): string {
  return JSON.stringify([...new FormData(form)].map(([key, value]) => [key, typeof value === 'string' ? value : '']));
}

const subscribeNothing = () => () => {};

export function BrandBrainForm({ version, ...props }: BrandBrainFormProps) {
  const [state, dispatch, pending] = useActionState<FormState<BrandBrainField>, FormData>(
    saveBrandBrain,
    initialFormState,
  );
  // A new saved version (after a successful save) remounts the fields with the
  // saved values, and the unsaved-changes baseline starts over.
  return <BrandBrainFields key={version} {...props} state={state} dispatch={dispatch} pending={pending} />;
}

function BrandBrainFields({
  organization,
  profile,
  canEdit,
  state,
  dispatch,
  pending,
}: Omit<BrandBrainFormProps, 'version'> & {
  state: FormState<BrandBrainField>;
  dispatch: (formData: FormData) => void;
  pending: boolean;
}) {
  const onSubmit = useSubmitWithoutReset(dispatch);
  const formRef = useRef<HTMLFormElement>(null);
  const snapshot = useRef<string | null>(null);
  const [dirty, setDirty] = useState(false);
  // false on the server and before hydration: the save button stays usable without JS.
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const errors = state.fieldErrors ?? {};

  const checkDirty = useCallback(() => {
    if (formRef.current && snapshot.current !== null) setDirty(serialize(formRef.current) !== snapshot.current);
  }, []);

  // The values rendered on mount are the saved ones: that is the baseline.
  useEffect(() => {
    if (formRef.current) snapshot.current = serialize(formRef.current);
  }, []);

  // Warn before leaving the page with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Take the user to the first invalid field.
  useEffect(() => {
    if (state.fieldErrors) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [state]);

  return (
    <form
      ref={formRef}
      id="brand-brain-form"
      action={dispatch}
      onSubmit={onSubmit}
      onInput={checkDirty}
      className="brand-form"
      noValidate
    >
      <fieldset className="plain" disabled={!canEdit}>
        <FormSection id="brand-identity" title="Identidade" description="Quem é a empresa. Dados da organização, usados em todo o Autopilot.">
          <div className="form-grid">
            <Field name="name" label="Nome da empresa" required maxLength={120} defaultValue={organization.name} error={errors.name} />
            <Field name="segment" label="Segmento" required maxLength={120} defaultValue={organization.segment} error={errors.segment} />
            <Field name="city" label="Cidade" required maxLength={120} defaultValue={organization.city} error={errors.city} />
          </div>
          <Field
            name="description"
            label="Descrição"
            multiline
            required
            maxLength={1000}
            placeholder="O que a empresa faz e para quem."
            defaultValue={organization.description}
            error={errors.description}
          />
        </FormSection>

        <FormSection id="brand-positioning" title="Posicionamento" description="O que diferencia a marca e o contexto que a IA precisa conhecer.">
          <ListInput
            name="differentials"
            label="Diferenciais"
            hint="Por que escolher esta empresa"
            initial={profile.differentials}
            limit={BRAND_LIMITS.differentials}
            placeholder="Digite um diferencial e pressione Enter"
            error={errors.differentials}
            onChange={checkDirty}
          />
          <Field
            name="brand_context"
            label="Contexto da marca"
            multiline
            maxLength={BRAND_LIMITS.context}
            placeholder="História, posicionamento, momento atual, o que mais a IA precisa saber."
            defaultValue={profile.context ?? ''}
            error={errors.brand_context}
          />
        </FormSection>

        <FormSection id="brand-audience" title="Público e persona" description="Para quem a marca fala. O cliente ideal, descrito como uma pessoa.">
          <Field
            name="audience"
            label="Público-alvo"
            multiline
            maxLength={BRAND_LIMITS.audience}
            placeholder="Quem compra da empresa: perfil, região, momento de vida ou de negócio."
            defaultValue={profile.audience ?? ''}
            error={errors.audience}
          />
          <Field
            name="persona_name"
            label="Nome da persona"
            maxLength={BRAND_LIMITS.personaName}
            placeholder="Ex.: Ana, dona de clínica"
            defaultValue={profile.persona.name}
            error={errors.persona_name}
          />
          <Field
            name="persona_description"
            label="Quem é"
            multiline
            maxLength={BRAND_LIMITS.personaDescription}
            defaultValue={profile.persona.description}
            error={errors.persona_description}
          />
          <div className="form-grid two">
            <ListInput
              name="persona_pains"
              label="Dores"
              initial={profile.persona.pains}
              limit={BRAND_LIMITS.personaItems}
              placeholder="Uma dor por vez"
              error={errors.persona_pains}
              onChange={checkDirty}
            />
            <ListInput
              name="persona_desires"
              label="Desejos"
              initial={profile.persona.desires}
              limit={BRAND_LIMITS.personaItems}
              placeholder="Um desejo por vez"
              error={errors.persona_desires}
              onChange={checkDirty}
            />
          </div>
        </FormSection>

        <FormSection id="brand-voice" title="Voz da marca" description="Como a marca fala. A IA segue estas regras em tudo o que produzir.">
          <Field
            name="tone_of_voice"
            label="Tom de voz"
            multiline
            maxLength={BRAND_LIMITS.toneOfVoice}
            placeholder="Ex.: próximo e confiante, sem jargões técnicos."
            defaultValue={profile.toneOfVoice ?? ''}
            error={errors.tone_of_voice}
          />
          <ListInput
            name="forbidden_words"
            label="Palavras e assuntos proibidos"
            hint="Separe por vírgula"
            initial={profile.forbiddenWords}
            limit={BRAND_LIMITS.forbiddenWords}
            placeholder="Ex.: barato, promoção relâmpago"
            splitOnComma
            error={errors.forbidden_words}
            onChange={checkDirty}
          />
        </FormSection>

        <FormSection id="brand-objectives" title="Objetivos" description="O que o marketing precisa gerar. Escolha sugestões ou escreva os seus; o primeiro é o principal.">
          <ListInput
            name="objectives"
            label="Objetivos de marketing"
            initial={profile.objectives}
            limit={BRAND_LIMITS.objectives}
            placeholder="Digite um objetivo e pressione Enter"
            suggestions={OBJECTIVE_SUGGESTIONS}
            error={errors.objectives}
            onChange={checkDirty}
          />
        </FormSection>

        <FormSection id="brand-visual" title="Identidade visual" description="Cores e logo que orientam as direções visuais dos conteúdos.">
          <ColorListInput initial={profile.colors} error={errors.colors} onChange={checkDirty} />
          <LogoField initial={profile.logoUrl ?? ''} error={errors.logo_url} />
        </FormSection>
      </fieldset>

      {canEdit && (
        <div className="save-bar" role="region" aria-label="Salvar Brand Brain">
          <div className="save-status" aria-live="polite">
            {pending ? (
              <span>Salvando…</span>
            ) : state.error ? (
              <FormAlert state={{ error: state.error }} />
            ) : dirty ? (
              <span className="unsaved">● Alterações não salvas</span>
            ) : state.message ? (
              <FormAlert state={{ message: state.message }} />
            ) : (
              <span className="hint">Tudo salvo</span>
            )}
          </div>
          <button className="btn primary" disabled={pending || (hydrated && !dirty && !state.error)}>
            {pending ? 'Salvando…' : 'Salvar Brand Brain'}
          </button>
        </div>
      )}
    </form>
  );
}

export function LogoField({ initial, error, idPrefix }: { initial: string; error?: string; idPrefix?: string }) {
  const [url, setUrl] = useState(initial);
  const preview = isHttpsUrl(url.trim()) ? url.trim() : null;
  // Many sites forbid showing their images elsewhere (CORP, hotlink protection),
  // or the URL is not an image at all: the preview then falls back to a notice.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const failed = preview !== null && failedUrl === preview;
  const imageRef = useRef<HTMLImageElement>(null);

  // An image that failed before hydration never fires onError for React.
  useEffect(() => {
    const image = imageRef.current;
    if (preview && image?.complete && image.naturalWidth === 0) setFailedUrl(preview);
  }, [preview]);

  return (
    <div className="logo-field">
      <div>
        <Field
          name="logo_url"
          idPrefix={idPrefix}
          label="URL do logo"
          type="url"
          inputMode="url"
          maxLength={BRAND_LIMITS.logoUrl}
          placeholder="https://…"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          error={error}
        />
        {failed && (
          <p className="hint logo-note">
            Não foi possível mostrar a prévia: o site pode bloquear a exibição da imagem fora dele. A URL ainda pode
            ser salva —{' '}
            <a className="link" href={preview} target="_blank" rel="noopener noreferrer">
              abra o link
            </a>{' '}
            para conferir se é o logo.
          </p>
        )}
      </div>
      {preview &&
        (failed ? (
          <div className="logo-preview logo-fallback" role="img" aria-label="Prévia do logo indisponível">
            <ImageOff size={20} aria-hidden />
            <span>Sem prévia</span>
          </div>
        ) : (
          // External, user-provided URL: a plain <img> avoids whitelisting hosts for next/image.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imageRef}
            key={preview}
            className="logo-preview"
            src={preview}
            alt="Prévia do logo"
            referrerPolicy="no-referrer"
            onError={() => setFailedUrl(preview)}
          />
        ))}
    </div>
  );
}

/** A Brand Brain section: title and purpose on the left, fields on the right (stacked on small screens). */
export function FormSection({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="card form-section split" aria-labelledby={id}>
      <div className="form-section-head">
        <h2 id={id}>{title}</h2>
        <p className="hint">{description}</p>
      </div>
      <div className="form-section-body">{children}</div>
    </section>
  );
}
