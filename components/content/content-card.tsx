'use client';

import { AlertTriangle, Loader2, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useRef, useState } from 'react';
import { deleteContentDraftAction, saveContentDraftAction } from '@/app/(app)/content/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { useSubmitWithoutReset } from '@/components/brand/use-submit';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import {
  CONTENT_FORMAT_LABELS,
  CONTENT_LIMITS,
  CONTENT_OBJECTIVES,
  OBJECTIVE_LABELS,
  REQUIRED_TEXT,
  type ContentFormat,
  type ContentStage,
} from '@/lib/content/constants';
import { approvalBlockers, isApproved, manuallyChangedFields, type ContentSnapshot, type ContentVersion } from '@/lib/content/review';
import type { ContentItem } from '@/lib/content/types';
import type { ContentField } from '@/lib/content/validation';
import { formatDateTime } from '@/components/strategy/strategy-view';
import { runContentRegeneration } from './content-client';
import { formatPlannedDate, STATUS_LABELS } from './labels';
import { ApproveButton, ContentHistory, ReopenButton } from './review-actions';

const L = CONTENT_LIMITS;

const FORMAT_LABEL: Record<string, string> = { ...CONTENT_FORMAT_LABELS, carousel: 'Carrossel' };

const SCRIPT_LABELS: Record<ContentFormat, string> = { post: 'Roteiro', story: 'Telas do story', reel: 'Roteiro do reel' };

export type ContentCardProps = {
  item: ContentItem;
  serviceName: string | null;
  /** The user may edit/delete it (a draft, and the role allows it). */
  editable: boolean;
  /** It may be rewritten by the AI (a draft of the active strategy). */
  regenerable: boolean;
  /** Pillars the draft may move to (active strategy's, plus its current one). */
  pillars: string[];
  /** Services the draft may link to (active ones, plus its current one). */
  services: { id: string; name: string }[];
  /** The user may approve drafts and reopen approved content (owner/admin). */
  canApprove: boolean;
  /** History of the piece, oldest first. */
  versions: ContentVersion[];
  /** Display names of the people in the history / approval. */
  people: Record<string, string>;
  /** The text the AI last wrote (when people changed it afterwards). */
  aiSnapshot: ContentSnapshot | null;
};

export function ContentCard(props: ContentCardProps) {
  const { item, serviceName } = props;
  const format = item.format;
  const warnings = item.generation?.warnings ?? [];
  const manualFields = manuallyChangedFields(props.versions);
  const approved = isApproved(item.status);
  const openTexts = !approved;

  return (
    <article id={`content-${item.id}`} className="card content-card" aria-labelledby={`content-${item.id}-title`}>
      <header className="content-card-head">
        <span className={`format-badge ${format}`}>{FORMAT_LABEL[format] ?? format}</span>
        {item.plannedDate && <span className="hint">{formatPlannedDate(item.plannedDate)}</span>}
        {manualFields.length > 0 && (
          <span className="pill edited-tag" title={`Alterado depois da IA: ${manualFields.join(', ')}`}>
            Editado manualmente
          </span>
        )}
        <span className={`pill status-${item.status}`}>{STATUS_LABELS[item.status]}</span>
      </header>

      <div className="content-tags">
        {item.pillar && <span className="pill pillar-tag">Pilar: {item.pillar}</span>}
        {item.objective && <span className="pill">{OBJECTIVE_LABELS[item.objective]}</span>}
        {serviceName && <span className="pill">Serviço: {serviceName}</span>}
      </div>

      <h3 id={`content-${item.id}-title`}>{item.title}</h3>
      {item.topic && (
        <p className="hint">
          <strong>Tema:</strong> {item.topic}
        </p>
      )}
      {item.concept && <p className="content-concept">{item.concept}</p>}

      {item.script && (
        <details className="content-text" open={openTexts}>
          <summary>{SCRIPT_LABELS[format as ContentFormat] ?? 'Roteiro'}</summary>
          <p className="pre">{item.script}</p>
        </details>
      )}
      {item.caption && (
        <details className="content-text" open={openTexts}>
          <summary>Legenda</summary>
          <p className="pre">{item.caption}</p>
        </details>
      )}
      {item.cta && (
        <p>
          <span className="label">CTA:</span> {item.cta}
        </p>
      )}
      {item.visualBrief && (
        <p className="hint">
          <strong>Direção visual:</strong> {item.visualBrief}
        </p>
      )}

      {warnings.length > 0 && (
        <div className="alert info" role="note">
          <strong>Avisos da validação</strong>
          <ul className="plain-list">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {approved && item.approvedAt && (
        <p className="approval-note">
          ✓ Aprovado{item.approvedBy && props.people[item.approvedBy] ? ` por ${props.people[item.approvedBy]}` : ''} em {formatDateTime(item.approvedAt)}
        </p>
      )}

      {props.editable && <DraftActions {...props} />}
      {!props.editable && item.status === 'draft' && <p className="hint">Somente leitura.</p>}
      {approved && (
        <div className="content-actions">
          {props.canApprove && item.status === 'approved' ? (
            <div className="cta">
              <ReopenButton item={item} />
            </div>
          ) : (
            <p className="hint">Conteúdo aprovado não é editado diretamente. Para alterar, um proprietário ou administrador precisa reabri-lo para revisão.</p>
          )}
        </div>
      )}

      <ContentHistory versions={props.versions} people={props.people} aiSnapshot={props.aiSnapshot} manualFields={manualFields} />
    </article>
  );
}

function DraftActions({ item, regenerable, pillars, services, canApprove }: ContentCardProps) {
  const [saveState, save, saving] = useActionState<FormState<ContentField>, FormData>(saveContentDraftAction, initialFormState);
  const [deleteState, remove, deleting] = useActionState<FormState, FormData>(deleteContentDraftAction, initialFormState);
  const [regen, setRegen] = useState<{ stage: ContentStage } | { error: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const router = useRouter();
  const busy = saving || deleting || (regen !== null && 'stage' in regen);

  useEffect(() => () => abort.current?.abort(), []);

  async function regenerate() {
    if (!window.confirm('Regenerar este rascunho? A versão atual (inclusive suas edições) será substituída.')) return;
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
      <details className="content-edit">
        <summary className="btn small">
          <Pencil size={14} aria-hidden /> Editar
        </summary>
        {/* Remounted per saved version so the fields show what was saved. */}
        <EditForm key={item.updatedAt} item={item} pillars={pillars} services={services} state={saveState} dispatch={save} pending={busy} />
      </details>

      <div className="cta">
        {canApprove && <ApproveButton item={item} blockers={approvalBlockers(item)} />}
        {regenerable && (
          <button type="button" className="btn small" onClick={regenerate} disabled={busy}>
            {regen && 'stage' in regen ? <Loader2 size={14} className="spin" aria-hidden /> : <RefreshCw size={14} aria-hidden />}{' '}
            {regen && 'stage' in regen ? 'Regenerando…' : 'Regenerar'}
          </button>
        )}
        <form id={`content-delete-${item.id}`} action={remove}>
          <input type="hidden" name="content_id" value={item.id} />
          <button
            type="submit"
            className="btn small ghost danger"
            disabled={busy}
            onClick={(event) => {
              if (!window.confirm('Excluir este rascunho? Esta ação não pode ser desfeita.')) event.preventDefault();
            }}
          >
            <Trash2 size={14} aria-hidden /> Excluir
          </button>
        </form>
      </div>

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
  state,
  dispatch,
  pending,
}: Pick<ContentCardProps, 'item' | 'pillars' | 'services'> & {
  state: FormState<ContentField>;
  dispatch: (formData: FormData) => void;
  pending: boolean;
}) {
  const onSubmit = useSubmitWithoutReset(dispatch);
  const errors = state.fieldErrors ?? {};
  const format = item.format as ContentFormat;
  const uses = REQUIRED_TEXT[format] ?? [];
  const prefix = `content-${item.id}`;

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
          options={pillars.map((pillar) => ({ value: pillar, label: pillar }))}
        />
        <SelectField
          id={`${prefix}-service`}
          name="service_id"
          label="Serviço relacionado"
          defaultValue={item.serviceId ?? ''}
          error={errors.serviceId}
          options={[{ value: '', label: 'Nenhum' }, ...services.map((service) => ({ value: service.id, label: service.name }))]}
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
