'use client';

// "Publicar no Instagram" for one approved piece on /content: the checklist
// (content approved, current creative approved, Instagram connected, format
// supported), "Publicar agora" (owner/admin; disabled with the exact reason
// otherwise), the progress while it runs and the result.
//
// Publishing runs on the server in the background (POST answers 202): this
// panel polls the publication and refreshes the page when it ends, so the rest
// of the page stays usable — and a reload still shows "Publicando…", because
// the state is in the database.

import { AlertTriangle, Check, CheckCircle2, Circle, ExternalLink, Loader2, RotateCcw, Send } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { formatDateTime } from '@/components/strategy/strategy-view';
import type { PublicationStage, PublicationView } from '@/lib/publishing/types';
import { PUBLICATION_FORMAT_LABELS, type PublishChecklist } from '@/lib/publishing/validation';
import { readPublication, startPublication } from './publishing-client';

const POLL_MS = 2500;

const STAGES: { key: Exclude<PublicationStage, 'failed'>; label: string }[] = [
  { key: 'uploading', label: 'Enviando a imagem para o Instagram' },
  { key: 'publishing', label: 'Publicando' },
  { key: 'done', label: 'Confirmado' },
];

export type PublishPanelProps = {
  contentId: string;
  checklist: PublishChecklist;
  publication: PublicationView | null;
  /** Owner/admin. */
  canPublish: boolean;
};

export function PublishPanel({ contentId, checklist, publication: initial, canPublish }: PublishPanelProps) {
  const router = useRouter();
  const [live, setLive] = useState<PublicationView | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The page data wins once it has caught up with the attempt this panel follows.
  const publication = live && (!initial || initial.id !== live.id || initial.status === 'publishing') ? live : initial;
  const running = publication?.status === 'publishing' || publication?.status === 'pending';
  const runningId = running ? publication.id : null;

  useEffect(() => {
    if (!runningId) return;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      try {
        const outcome = await readPublication(runningId, controller.signal);
        if (!outcome.ok) return;
        setLive(outcome.publication);
        if (outcome.publication.status === 'publishing' || outcome.publication.status === 'pending') return;
        clearInterval(timer);
        router.refresh();
      } catch {
        // Network hiccup or unmount: the next tick tries again.
      }
    }, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [runningId, router]);

  async function publish() {
    setStarting(true);
    setError(null);
    const outcome = await startPublication(contentId);
    setStarting(false);
    if (!outcome.ok) {
      setError(outcome.message);
      // Published or started meanwhile (another tab, another admin): show it.
      if (outcome.code === 'already_published' || outcome.code === 'in_progress') router.refresh();
      return;
    }
    setLive(outcome.publication);
  }

  if (publication?.status === 'published') {
    return (
      <section className="publish-panel is-published" aria-label="Publicação no Instagram">
        <div className="publish-title">
          <CheckCircle2 size={16} aria-hidden /> Publicado no Instagram
        </div>
        <dl className="publish-facts">
          {publication.completedAt && (
            <div>
              <dt>Quando</dt>
              <dd>{formatDateTime(publication.completedAt)}</dd>
            </div>
          )}
          {publication.accountName && (
            <div>
              <dt>Conta</dt>
              <dd>{`@${publication.accountName}`}</dd>
            </div>
          )}
          <div>
            <dt>Formato</dt>
            <dd>{PUBLICATION_FORMAT_LABELS[publication.format]}</dd>
          </div>
        </dl>
        {publication.permalink ? (
          <a className="btn small" href={publication.permalink} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} aria-hidden /> Abrir publicação
          </a>
        ) : (
          <p className="hint">O Instagram não informou o link desta publicação.</p>
        )}
      </section>
    );
  }

  const disabled = !checklist.ready || !canPublish || starting || running;

  return (
    <section className={`publish-panel${running ? ' is-running' : ''}`} aria-label="Publicação no Instagram" aria-busy={running}>
      <div className="publish-title">
        <Send size={15} aria-hidden /> Publicar no Instagram
      </div>

      {running ? (
        <ol className="stage-list publish-stages" aria-live="polite">
          {STAGES.map((stage, index) => {
            const current = STAGES.findIndex((item) => item.key === publication.stage);
            const state = index < current ? 'done' : index === current ? 'active' : '';
            return (
              <li key={stage.key} className={`stage ${state}`}>
                <span className="stage-mark" aria-hidden>
                  {state === 'done' ? <Check size={12} /> : state === 'active' ? <Loader2 size={12} /> : null}
                </span>
                {stage.label}
              </li>
            );
          })}
        </ol>
      ) : (
        <>
          {publication?.status === 'failed' && (
            <div className="alert error" role="alert">
              <strong>Publicação não concluída.</strong> {publication.message}
            </div>
          )}
          <ul className="readiness-list publish-checklist">
            {checklist.checks.map((check) => (
              <li key={check.key} className={check.ok ? 'ok' : 'missing'}>
                {check.ok ? <CheckCircle2 size={13} aria-hidden /> : <Circle size={13} aria-hidden />} {check.label}
              </li>
            ))}
          </ul>
        </>
      )}

      {error && (
        <div className="alert error" role="alert">
          <AlertTriangle size={14} aria-hidden /> {error}
        </div>
      )}

      <div className="action-row">
        <button type="button" className="btn primary small" onClick={publish} disabled={disabled} aria-describedby={`publish-reason-${contentId}`}>
          {running || starting ? (
            <>
              <Loader2 size={14} className="spin" aria-hidden /> Publicando…
            </>
          ) : publication?.status === 'failed' ? (
            <>
              <RotateCcw size={14} aria-hidden /> Tentar novamente
            </>
          ) : (
            <>
              <Send size={14} aria-hidden /> Publicar agora
            </>
          )}
        </button>
      </div>
      {!running && checklist.blockedReason && (
        <p className="hint" id={`publish-reason-${contentId}`}>
          {checklist.blockedReason}
        </p>
      )}
      {running && <p className="hint">Você pode continuar usando a página enquanto publicamos.</p>}
    </section>
  );
}
