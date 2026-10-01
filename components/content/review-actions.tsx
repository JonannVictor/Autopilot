'use client';

import { CheckCircle2, History, RotateCcw } from 'lucide-react';
import { useActionState, useEffect, useRef, useState } from 'react';
import { approveContentAction, reopenContentAction } from '@/app/(app)/content/actions';
import { FormAlert } from '@/components/auth/form-parts';
import { formatDateTime } from '@/components/strategy/strategy-view';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { CONTENT_FORMAT_LABELS, type ContentFormat } from '@/lib/content/constants';
import type { ContentItemHistory } from '@/lib/content/repository';
import { EVENT_LABELS, FIELD_LABELS } from '@/lib/content/review';
import type { ContentItem } from '@/lib/content/types';
import { formatPlannedDate } from './labels';

type Action = (state: FormState, formData: FormData) => Promise<FormState>;

/** What the confirmation dialogs show and send. */
export type ReviewedContent = Pick<ContentItem, 'id' | 'updatedAt' | 'title' | 'format' | 'plannedDate' | 'pillar'>;

/**
 * A button that opens a confirmation dialog holding the real form. The dialog
 * is only mounted when the button is first used, so the list does not carry
 * one per card; `mounted` renders it from the server instead (the piece opened
 * with ?item=), where the form also works as a plain POST.
 */
function ConfirmDialog({
  formId,
  action,
  hidden,
  trigger,
  title,
  confirmLabel,
  tone,
  mounted: mountedOnServer,
  children,
}: {
  formId: string;
  action: Action;
  hidden: Record<string, string>;
  trigger: React.ReactNode;
  title: string;
  confirmLabel: string;
  tone: 'primary' | 'ghost';
  mounted: boolean;
  children: React.ReactNode;
}) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(action, initialFormState);
  const [mounted, setMounted] = useState(mountedOnServer);
  const [open, setOpen] = useState(false);
  const titleId = `${formId}-title`;

  return (
    <>
      <button
        type="button"
        className={`btn small ${tone === 'primary' ? 'primary' : ''}`}
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
      >
        {trigger}
      </button>
      {mounted && (
        <dialog
          ref={(node) => {
            if (node && open && !node.open) node.showModal();
          }}
          className="confirm-dialog"
          aria-labelledby={titleId}
          onClose={() => setOpen(false)}
        >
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
              <button type="button" className="btn ghost" onClick={(event) => event.currentTarget.closest('dialog')?.close()} disabled={pending}>
                Cancelar
              </button>
              <button type="submit" className={`btn ${tone === 'primary' ? 'primary' : 'danger'}`} disabled={pending}>
                {pending ? 'Enviando…' : confirmLabel}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}

function Summary({ item }: { item: ReviewedContent }) {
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

export function ApproveButton({ item, blockers, mounted }: { item: ReviewedContent; blockers: string[]; mounted: boolean }) {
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
      mounted={mounted}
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

export function ReopenButton({ item, mounted }: { item: ReviewedContent; mounted: boolean }) {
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
      mounted={mounted}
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

type HistoryState =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  /** `count`: the number of records the page showed when it was read. */
  | { status: 'ready'; history: ContentItemHistory; count: number };

const HISTORY_ERROR = 'Não foi possível carregar o histórico agora.';

async function fetchHistory(contentId: string, count: number): Promise<HistoryState> {
  try {
    const response = await fetch(`/api/content/${contentId}/history`, { cache: 'no-store' });
    // An HTML page (login) instead of JSON means the session ended.
    if (!(response.headers.get('content-type') ?? '').includes('json')) return { status: 'error', message: 'Sua sessão expirou. Entre novamente.' };
    const body = await response.json();
    if (!response.ok) return { status: 'error', message: body?.message ?? HISTORY_ERROR };
    return { status: 'ready', history: body as ContentItemHistory, count };
  } catch {
    return { status: 'error', message: HISTORY_ERROR };
  }
}

/**
 * What happened to a piece, oldest first: what the AI wrote and what people
 * changed. The list only knows how many records there are; the records are
 * read when the user opens it (or come from the server for ?item=).
 */
export function ContentHistory({
  contentId,
  count,
  manualFields,
  initial,
  fallbackHref,
}: {
  contentId: string;
  /** Records in the history (what the summary shows). */
  count: number;
  /** Fields people changed after the AI (the AI text is shown only then). */
  manualFields: string[];
  /** The history already read by the server (piece opened with ?item=). */
  initial: ContentItemHistory | null;
  /** Where browsers without JavaScript read it. */
  fallbackHref: string;
}) {
  const [open, setOpen] = useState(initial !== null);
  const [state, setState] = useState<HistoryState>(initial ? { status: 'ready', history: initial, count } : { status: 'idle' });
  const request = useRef(0);

  function read() {
    const id = ++request.current;
    setState({ status: 'loading' });
    void fetchHistory(contentId, count).then((next) => {
      if (id === request.current) setState(next);
    });
  }

  // A save, approval or reopening adds a record and the page refreshes `count`:
  // an open history is read again (the current records stay on screen meanwhile).
  const stale = open && state.status === 'ready' && state.count !== count;
  useEffect(() => {
    if (!stale) return;
    const id = ++request.current;
    void fetchHistory(contentId, count).then((next) => {
      if (id === request.current) setState(next);
    });
  }, [stale, contentId, count]);

  if (count === 0) return null;
  return (
    <details className="content-history" open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          setOpen(!open);
          if (!open && (state.status === 'idle' || state.status === 'error')) read();
        }}
      >
        <History size={14} aria-hidden /> Histórico · {count} {count === 1 ? 'registro' : 'registros'}
      </summary>
      {state.status === 'ready' ? (
        <HistoryList history={state.history} manualFields={manualFields} />
      ) : state.status === 'error' ? (
        <div className="alert error" role="alert">
          {state.message}{' '}
          <button type="button" className="btn small ghost" onClick={() => read()}>
            Tentar de novo
          </button>
        </div>
      ) : state.status === 'loading' ? (
        <ol className="history-list" aria-busy="true" aria-label="Carregando o histórico">
          {Array.from({ length: Math.min(count, 4) }, (_, index) => (
            <li key={index} className="skeleton history-skeleton" />
          ))}
        </ol>
      ) : (
        <noscript>
          <a className="link" href={fallbackHref}>
            Ver o histórico
          </a>
        </noscript>
      )}
    </details>
  );
}

function HistoryList({ history: { versions, people, aiSnapshot }, manualFields }: { history: ContentItemHistory; manualFields: string[] }) {
  return (
    <>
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
    </>
  );
}
