'use client';

import { AlertTriangle, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useRef, useState } from 'react';
import { deleteContentDraftAction, saveContentDraftAction } from '@/app/(app)/content/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { useSubmitWithoutReset } from '@/components/brand/use-submit';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { CONTENT_LIMITS, CONTENT_OBJECTIVES, OBJECTIVE_LABELS, REQUIRED_TEXT, type ContentFormat, type ContentStage } from '@/lib/content/constants';
import type { ContentItem } from '@/lib/content/types';
import type { ContentField } from '@/lib/content/validation';
import { runContentRegeneration } from './content-client';
import { SCRIPT_LABELS } from './labels';
import { ApproveButton } from './review-actions';

const L = CONTENT_LIMITS;

/** What the editor and the approval dialog of a draft need. */
export type EditableContent = Pick<
  ContentItem,
  | 'id'
  | 'updatedAt'
  | 'format'
  | 'title'
  | 'topic'
  | 'concept'
  | 'objective'
  | 'pillar'
  | 'serviceId'
  | 'plannedDate'
  | 'script'
  | 'caption'
  | 'cta'
  | 'visualBrief'
>;

export type ServiceOption = { id: string; name: string };

export type DraftActionsProps = {
  item: EditableContent;
  /** It may be rewritten by the AI (a draft of the active strategy). */
  regenerable: boolean;
  /** The user may approve drafts (owner/admin). */
  canApprove: boolean;
  /** What stops the approval (empty: it can be approved). */
  blockers: string[];
  /** The active strategy's pillars (the same list for every card; the draft's own is added). */
  pillars: string[];
  /** Active services (the same list for every card). */
  services: ServiceOption[];
  /** The draft's service when it is no longer active (still selectable for it). */
  ownService: ServiceOption | null;
  /** Opened from the URL (?item=): editor and approval dialog rendered by the server too. */
  expanded: boolean;
  /** The same draft opened from the URL, for browsers without JavaScript. */
  fallbackHref: string;
};

/**
 * Actions of a draft. The editor and the approval dialog are only mounted
 * when the user opens them: the list does not carry a form per card.
 */
export function DraftActions({ item, regenerable, canApprove, blockers, pillars, services, ownService, expanded, fallbackHref }: DraftActionsProps) {
  const [saveState, save, saving] = useActionState<FormState<ContentField>, FormData>(saveContentDraftAction, initialFormState);
  const [deleteState, remove, deleting] = useActionState<FormState, FormData>(deleteContentDraftAction, initialFormState);
  const [regen, setRegen] = useState<{ stage: ContentStage } | { error: string } | null>(null);
  const [confirming, setConfirming] = useState<'regenerate' | 'delete' | null>(null);
  const [editing, setEditing] = useState(expanded);
  const abort = useRef<AbortController | null>(null);
  const deleteForm = useRef<HTMLFormElement | null>(null);
  const deleteConfirmed = useRef(false);
  const router = useRouter();
  const busy = saving || deleting || (regen !== null && 'stage' in regen);

  useEffect(() => () => abort.current?.abort(), []);

  async function regenerate() {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setRegen({ stage: 'preparing' });
    try {
      const outcome = await runContentRegeneration({ contentId: item.id, signal: controller.signal, onStage: (stage) => setRegen({ stage }) });
      if (controller.signal.aborted) return;
      if (outcome.type === 'error') {
        setRegen({ error: outcome.message });
        return;
      }
      setRegen(null);
      router.refresh();
    } catch {
      if (!controller.signal.aborted) setRegen({ error: 'A conexão foi interrompida durante a regeneração.' });
    }
  }

  return (
    <div className="content-actions">
      <div className="action-row">
        {canApprove && <ApproveButton item={item} blockers={blockers} mounted={expanded} />}
        {regenerable && (
          <button type="button" className="btn small" onClick={() => setConfirming('regenerate')} disabled={busy}>
            {regen && 'stage' in regen ? <Loader2 size={14} className="spin" aria-hidden /> : <RefreshCw size={14} aria-hidden />}{' '}
            {regen && 'stage' in regen ? 'Regenerando…' : 'Regenerar'}
          </button>
        )}
        <details className="content-edit" open={editing}>
          <summary
            className="btn small"
            onClick={(event) => {
              // React opens it (no frame with an empty panel): the form mounts in the same update.
              event.preventDefault();
              setEditing(!editing);
            }}
          >
            <Pencil size={14} aria-hidden /> Editar
          </summary>
          {editing ? (
            // Remounted per saved version so the fields show what was saved.
            <EditForm
              key={item.updatedAt}
              item={item}
              pillars={pillars}
              services={services}
              ownService={ownService}
              state={saveState}
              dispatch={save}
              pending={busy}
            />
          ) : (
            <noscript>
              <a className="link" href={fallbackHref}>
                Abrir o editor
              </a>
            </noscript>
          )}
        </details>
        <form
          id={`content-delete-${item.id}`}
          ref={deleteForm}
          action={remove}
          className="action-end"
          onSubmit={(event) => {
            if (!deleteConfirmed.current) {
              event.preventDefault();
              setConfirming('delete');
            }
            deleteConfirmed.current = false;
          }}
        >
          <input type="hidden" name="content_id" value={item.id} />
          <button type="submit" className="btn small ghost danger" disabled={busy}>
            <Trash2 size={14} aria-hidden /> Excluir
          </button>
        </form>
      </div>

      <ConfirmDialog
        open={confirming === 'regenerate'}
        title="Regenerar este rascunho?"
        message="A versão atual (inclusive suas edições) será substituída."
        confirmLabel="Regenerar"
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          void regenerate();
        }}
      />
      <ConfirmDialog
        open={confirming === 'delete'}
        title="Excluir este rascunho?"
        message="Esta ação não pode ser desfeita."
        confirmLabel="Excluir"
        tone="danger"
        pending={deleting}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          deleteConfirmed.current = true;
          deleteForm.current?.requestSubmit();
        }}
      />

      {!canApprove && <p className="hint">A aprovação é feita por um proprietário ou administrador.</p>}

      <div aria-live="polite">
        {regen && 'error' in regen && (
          <div className="alert error" role="alert">
            <AlertTriangle size={14} aria-hidden /> {regen.error}
          </div>
        )}
        <FormAlert state={deleteState} />
      </div>
    </div>
  );
}

function EditForm({
  item,
  pillars,
  services,
  ownService,
  state,
  dispatch,
  pending,
}: Pick<DraftActionsProps, 'item' | 'pillars' | 'services' | 'ownService'> & {
  state: FormState<ContentField>;
  dispatch: (formData: FormData) => void;
  pending: boolean;
}) {
  const onSubmit = useSubmitWithoutReset(dispatch);
  const errors = state.fieldErrors ?? {};
  const format = item.format as ContentFormat;
  const uses = REQUIRED_TEXT[format] ?? [];
  const prefix = `content-${item.id}`;
  const pillarOptions = [...new Set([...pillars, ...(item.pillar ? [item.pillar] : [])])];
  const serviceOptions = ownService ? [...services, ownService] : services;

  return (
    <form id={`content-edit-${item.id}`} action={dispatch} onSubmit={onSubmit} className="brand-form content-form" noValidate>
      <input type="hidden" name="content_id" value={item.id} />
      <Field name="title" idPrefix={prefix} label="Título / gancho" required maxLength={L.title} defaultValue={item.title} error={errors.title} />
      <Field name="topic" idPrefix={prefix} label="Tema" required maxLength={L.topic} defaultValue={item.topic ?? ''} error={errors.topic} />
      <Field
        name="concept"
        idPrefix={prefix}
        label="Ideia / conceito"
        multiline
        required
        maxLength={L.concept}
        defaultValue={item.concept ?? ''}
        error={errors.concept}
      />

      <div className="form-grid">
        <SelectField
          id={`${prefix}-objective`}
          name="objective"
          label="Objetivo"
          defaultValue={item.objective ?? ''}
          error={errors.objective}
          options={CONTENT_OBJECTIVES.map((objective) => ({ value: objective, label: OBJECTIVE_LABELS[objective] }))}
        />
        <SelectField
          id={`${prefix}-pillar`}
          name="pillar"
          label="Pilar"
          defaultValue={item.pillar ?? ''}
          error={errors.pillar}
          options={pillarOptions.map((pillar) => ({ value: pillar, label: pillar }))}
        />
        <SelectField
          id={`${prefix}-service`}
          name="service_id"
          label="Serviço relacionado"
          defaultValue={item.serviceId ?? ''}
          error={errors.serviceId}
          options={[{ value: '', label: 'Nenhum' }, ...serviceOptions.map((service) => ({ value: service.id, label: service.name }))]}
        />
        <Field
          name="planned_date"
          idPrefix={prefix}
          label="Data planejada"
          type="date"
          defaultValue={item.plannedDate ?? ''}
          error={errors.plannedDate}
        />
      </div>

      {format !== 'post' && (
        <TextArea
          id={`${prefix}-script`}
          name="script"
          label={SCRIPT_LABELS[format]}
          maxLength={L.script}
          defaultValue={item.script ?? ''}
          error={errors.script}
          required={uses.includes('script')}
        />
      )}
      {format !== 'story' && (
        <TextArea
          id={`${prefix}-caption`}
          name="caption"
          label="Legenda"
          maxLength={L.caption}
          defaultValue={item.caption ?? ''}
          error={errors.caption}
          required={uses.includes('caption')}
        />
      )}
      <Field name="cta" idPrefix={prefix} label="CTA (opcional)" maxLength={L.cta} defaultValue={item.cta ?? ''} error={errors.cta} />
      <Field
        name="visual_brief"
        idPrefix={prefix}
        label="Direção visual (opcional)"
        multiline
        maxLength={L.visualBrief}
        defaultValue={item.visualBrief ?? ''}
        error={errors.visualBrief}
      />

      <div className="save-bar">
        <div className="save-status" aria-live="polite">
          <FormAlert state={state} />
        </div>
        <div className="save-actions">
          <button type="submit" className="btn primary" disabled={pending}>
            {pending ? 'Salvando…' : 'Salvar rascunho'}
          </button>
        </div>
      </div>
    </form>
  );
}

function SelectField({
  id,
  name,
  label,
  defaultValue,
  error,
  options,
}: {
  id: string;
  name: string;
  label: string;
  defaultValue: string;
  error?: string;
  options: { value: string; label: string }[];
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} name={name} defaultValue={defaultValue} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error && (
        <span id={`${id}-error`} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

function TextArea({
  id,
  name,
  label,
  maxLength,
  defaultValue,
  error,
  required,
}: {
  id: string;
  name: string;
  label: string;
  maxLength: number;
  defaultValue: string;
  error?: string;
  required?: boolean;
}) {
  // Taller than Field's textarea: scripts and captions need room.
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        name={name}
        rows={8}
        maxLength={maxLength}
        required={required}
        defaultValue={defaultValue}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <span id={`${id}-error`} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}
