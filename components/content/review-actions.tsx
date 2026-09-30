'use client';

import { CheckCircle2, History, RotateCcw } from 'lucide-react';
import { useActionState, useRef } from 'react';
import { approveContentAction, reopenContentAction } from '@/app/(app)/content/actions';
import { FormAlert } from '@/components/auth/form-parts';
import { formatDateTime } from '@/components/strategy/strategy-view';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { CONTENT_FORMAT_LABELS, type ContentFormat } from '@/lib/content/constants';
import { EVENT_LABELS, FIELD_LABELS, type ContentSnapshot, type ContentVersion } from '@/lib/content/review';
import type { ContentItem } from '@/lib/content/types';
import { formatPlannedDate } from './labels';

type Action = (state: FormState, formData: FormData) => Promise<FormState>;

/**
 * A button that opens a confirmation dialog holding the real form. The form
 * is rendered (inside the closed <dialog>) from the server too, so it also
 * works as a plain POST.
 */
function ConfirmDialog({
  formId,
  action,
  hidden,
  trigger,
  title,
  confirmLabel,
  tone,
  children,
}: {
  formId: string;
  action: Action;
  hidden: Record<string, string>;
  trigger: React.ReactNode;
  title: string;
  confirmLabel: string;
  tone: 'primary' | 'ghost';
  children: React.ReactNode;
}) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(action, initialFormState);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = `${formId}-title`;

  return (
    <>
      <button type="button" className={`btn small ${tone === 'primary' ? 'primary' : ''}`} onClick={() => dialog.current?.showModal()}>
        {trigger}
      </button>
      <dialog ref={dialog} className="confirm-dialog" aria-labelledby={titleId}>
        <form id={formId} action={dispatch} className="confirm-form">
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <h2 id={titleId}>{title}</h2>
          {children}
          <div aria-live="polite">
            <FormAlert state={state} />
          </div>
          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={() => dialog.current?.close()} disabled={pending}>
              Cancelar
            </button>
            <button type="submit" className={`btn ${tone === 'primary' ? 'primary' : 'danger'}`} disabled={pending}>
              {pending ? 'Enviando…' : confirmLabel}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

function Summary({ item }: { item: ContentItem }) {
  const format = CONTENT_FORMAT_LABELS[item.format as ContentFormat] ?? item.format;
  return (
    <dl className="confirm-summary">
      <dt>Conteúdo</dt>
      <dd>
        <strong>{item.title}</strong>
      </dd>
      <dt>Formato e data</dt>
      <dd>
        {format} · {item.plannedDate ? formatPlannedDate(item.plannedDate) : 'sem data'}
      </dd>
      <dt>Pilar</dt>
      <dd>{item.pillar ?? '—'}</dd>
    </dl>
  );
}

export function ApproveButton({ item, blockers }: { item: ContentItem; blockers: string[] }) {
  if (blockers.length > 0) {
    return (
      <p className="hint approve-blocked">
        <strong>Para aprovar:</strong> {blockers.join(' ')}
      </p>
    );
  }
  return (
    <ConfirmDialog
      formId={`content-approve-${item.id}`}
      action={approveContentAction}
      hidden={{ content_id: item.id, expected_updated_at: item.updatedAt }}
      trigger={
        <>
          <CheckCircle2 size={14} aria-hidden /> Aprovar
        </>
      }
      title="Aprovar este conteúdo?"
      confirmLabel="Confirmar aprovação"
      tone="primary"
    >
      <Summary item={item} />
      <ul className="plain-list confirm-notes">
        <li>
          Será aprovada a versão salva agora (última alteração em {formatDateTime(item.updatedAt)}). Edições não salvas no formulário não
          entram.
        </li>
        <li>Depois de aprovado, o conteúdo não pode ser editado, regenerado, excluído nem mudar de data diretamente.</li>
        <li>Para alterar, será preciso reabri-lo para revisão. Nada é publicado automaticamente.</li>
      </ul>
    </ConfirmDialog>
  );
}

export function ReopenButton({ item }: { item: ContentItem }) {
  return (
    <ConfirmDialog
      formId={`content-reopen-${item.id}`}
      action={reopenContentAction}
      hidden={{ content_id: item.id }}
      trigger={
        <>
          <RotateCcw size={14} aria-hidden /> Reabrir para revisão
        </>
      }
      title="Reabrir para revisão?"
      confirmLabel="Reabrir para revisão"
      tone="ghost"
    >
      <Summary item={item} />
      <ul className="plain-list confirm-notes">
        <li>O conteúdo volta a ser rascunho e perde a aprovação atual.</li>
        <li>A versão aprovada continua registrada no histórico.</li>
        <li>Depois das alterações, ele precisa ser aprovado de novo.</li>
      </ul>
    </ConfirmDialog>
  );
}

/** What happened to a piece, oldest first: what the AI wrote and what people changed. */
export function ContentHistory({
  versions,
  people,
  aiSnapshot,
  manualFields,
}: {
  versions: ContentVersion[];
  people: Record<string, string>;
  /** The text the AI last wrote, shown when people changed it afterwards. */
  aiSnapshot: ContentSnapshot | null;
  manualFields: string[];
}) {
  if (versions.length === 0) return null;
  return (
    <details className="content-history">
      <summary>
        <History size={14} aria-hidden /> Histórico · {versions.length} {versions.length === 1 ? 'registro' : 'registros'}
      </summary>
      <ol className="history-list">
        {versions.map((version) => (
          <li key={version.id} className={`history-item event-${version.event}`}>
            <span className="history-event">
              v{version.version} · {EVENT_LABELS[version.event]}
            </span>
            <span className="hint">
              {version.createdBy ? (people[version.createdBy] ?? 'Membro da equipe') : 'Sistema'} · {formatDateTime(version.createdAt)}
            </span>
            {version.changedFields.length > 0 && version.event !== 'generated' && version.event !== 'created' && (
              <span className="hint">Alterou: {version.changedFields.map((field) => FIELD_LABELS[field] ?? field).join(', ')}</span>
            )}
          </li>
        ))}
      </ol>
      {aiSnapshot && manualFields.length > 0 && (
        <details className="content-text ai-original">
          <summary>Ver o que a IA escreveu (antes das edições manuais)</summary>
          <div className="pre">
            <strong>{aiSnapshot.title}</strong>
            {aiSnapshot.topic && `\nTema: ${aiSnapshot.topic}`}
            {aiSnapshot.concept && `\n\n${aiSnapshot.concept}`}
            {aiSnapshot.script && `\n\nRoteiro:\n${aiSnapshot.script}`}
            {aiSnapshot.caption && `\n\nLegenda:\n${aiSnapshot.caption}`}
            {aiSnapshot.cta && `\n\nCTA: ${aiSnapshot.cta}`}
          </div>
        </details>
      )}
    </details>
  );
}
