'use client';

// "Publicar no Instagram" for one approved piece on /content: the checklist
// (content approved, current creative approved, Instagram connected, format
// supported), "Publicar agora" and "Agendar" (owner/admin; disabled with the
// exact reason otherwise), the schedule (time in the organization's zone, the
// account, "Alterar horário", "Cancelar agendamento"), automatic retries, the
// progress while it runs and the result.
//
// Publishing runs on the server in the background (POST answers 202; a
// scheduled one is started by the scheduler): this panel polls the
// publication while it runs — and from its scheduled time on — and refreshes
// the page when it ends. A reload shows the same state: it is in the database.

import { AlertTriangle, CalendarClock, Check, CheckCircle2, Circle, ExternalLink, Loader2, RotateCcw, Send, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { formatDateTime } from '@/components/strategy/strategy-view';
import type { PublicationStage, PublicationView } from '@/lib/publishing/types';
import { PUBLICATION_FORMAT_LABELS, type PublishChecklist } from '@/lib/publishing/validation';
import { formatScheduleTime } from '@/lib/scheduler/validation';
import { cancelScheduledPublication, readPublication, schedulePublication, startPublication } from './publishing-client';

const POLL_MS = 2500;
/** While waiting for a scheduled time (or a retry) that has passed: the scheduler runs every minute. */
const WAIT_POLL_MS = 10_000;

const STAGES: { key: Exclude<PublicationStage, 'failed' | 'waiting'>; label: string }[] = [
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
  /** The organization's IANA zone and how people read it ("Horário de Brasília"). */
  timeZone: string;
  timeZoneLabel: string;
  /** The connected account (shown on a schedule before it goes out). */
  accountName: string | null;
  /** What "Agendar" starts with ("YYYY-MM-DDTHH:mm" in the zone). */
  defaultScheduleAt: string;
};

function isWaiting(publication: PublicationView | null): publication is PublicationView & { status: 'scheduled' | 'pending' } {
  return publication?.status === 'scheduled' || publication?.status === 'pending';
}

export function PublishPanel({ contentId, checklist, publication: initial, canPublish, timeZone, timeZoneLabel, accountName, defaultScheduleAt }: PublishPanelProps) {
  const router = useRouter();
  // The latest state this panel saw (polling, or the answer of its own action).
  const [live, setLive] = useState<{ view: PublicationView; fromAction: boolean } | null>(null);
  const [busy, setBusy] = useState<'publish' | 'schedule' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleAt, setScheduleAt] = useState(defaultScheduleAt);

  // The page data wins once it shows the end of the attempt this panel follows.
  const publication =
    live && (live.fromAction || !initial || initial.id !== live.view.id || initial.status === 'publishing' || isWaiting(initial)) ? live.view : initial;
  const running = publication?.status === 'publishing';
  const waiting = isWaiting(publication);
  const watchedId = running || waiting ? publication.id : null;
  const dueAt = waiting ? (publication.status === 'pending' ? publication.nextRetryAt : publication.scheduledFor) : null;

  useEffect(() => {
    if (!watchedId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const outcome = await readPublication(watchedId, controller.signal);
        if (outcome.ok) {
          setLive({ view: outcome.publication, fromAction: false });
          const status = outcome.publication.status;
          if (status !== 'publishing' && status !== 'scheduled' && status !== 'pending') {
            router.refresh();
            return;
          }
          if (status !== (running ? 'publishing' : waiting ? publication?.status : null)) router.refresh();
        }
      } catch {
        // Network hiccup or unmount: the next tick tries again.
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, running ? POLL_MS : WAIT_POLL_MS);
    };
    // Waiting: nothing changes before the time comes (+ the scheduler's minute).
    const delay = running ? POLL_MS : Math.max(WAIT_POLL_MS, (dueAt ? new Date(dueAt).getTime() - Date.now() : 0) + 15_000);
    // setTimeout overflows above ~24.8 days: far schedules are simply not watched (a reload shows them).
    if (delay < 2 ** 31 - 1) timer = setTimeout(poll, delay);
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [watchedId, running, waiting, dueAt, publication?.status, router]);

  async function act(kind: 'publish' | 'schedule' | 'cancel', call: () => ReturnType<typeof startPublication>) {
    setBusy(kind);
    setError(null);
    const outcome = await call();
    setBusy(null);
    if (!outcome.ok) {
      setError(outcome.message);
      // Changed meanwhile (another tab, another admin, the scheduler): show it.
      if (['already_published', 'in_progress', 'already_running', 'not_cancellable'].includes(outcome.code ?? '')) router.refresh();
      return;
    }
    setScheduling(false);
    setLive({ view: outcome.publication, fromAction: true });
    if (kind !== 'publish') router.refresh();
  }

  const publish = () => act('publish', () => startPublication(contentId));
  const schedule = () => act('schedule', () => schedulePublication(contentId, scheduleAt));
  const cancel = () => publication && act('cancel', () => cancelScheduledPublication(publication.id));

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

  const canAct = checklist.ready && canPublish && !busy && !running;
  const account = publication?.accountName ?? accountName;

  const scheduleForm = scheduling && (
    <div className="publish-schedule" role="group" aria-labelledby={`schedule-label-${contentId}`}>
      <label id={`schedule-label-${contentId}`} htmlFor={`schedule-at-${contentId}`} className="label">
        Data e hora ({timeZoneLabel})
      </label>
      <div className="publish-schedule-row">
        <input
          id={`schedule-at-${contentId}`}
          type="datetime-local"
          step={60}
          value={scheduleAt}
          onChange={(event) => setScheduleAt(event.target.value)}
          required
        />
        <button type="button" className="btn primary small" onClick={schedule} disabled={!canAct || !scheduleAt}>
          {busy === 'schedule' ? <Loader2 size={14} className="spin" aria-hidden /> : <CalendarClock size={14} aria-hidden />} Confirmar
        </button>
        <button type="button" className="btn ghost small" onClick={() => setScheduling(false)} disabled={Boolean(busy)}>
          Voltar
        </button>
      </div>
      <p className="hint">Publica automaticamente no horário escolhido (até cerca de 1 minuto depois). Mínimo de 5 minutos a partir de agora.</p>
    </div>
  );

  return (
    <section
      className={`publish-panel${running ? ' is-running' : ''}${waiting ? ' is-scheduled' : ''}`}
      aria-label="Publicação no Instagram"
      aria-busy={running}
    >
      <div className="publish-title">
        {waiting ? <CalendarClock size={15} aria-hidden /> : <Send size={15} aria-hidden />}{' '}
        {publication?.status === 'scheduled' ? 'Agendado no Instagram' : publication?.status === 'pending' ? 'Nova tentativa agendada' : 'Publicar no Instagram'}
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
      ) : waiting ? (
        <>
          {publication.status === 'pending' && (
            <div className="alert warning" role="status">
              <strong>Falha temporária.</strong> {publication.message}{' '}
              {publication.nextRetryAt && `Nova tentativa automática ${formatScheduleTime(publication.nextRetryAt, timeZone)}`}
              {publication.maxAttempts && ` (tentativa ${publication.attempts + 1} de ${publication.maxAttempts}).`}
            </div>
          )}
          <dl className="publish-facts">
            {publication.scheduledFor && (
              <div>
                <dt>Agendado para</dt>
                <dd>
                  {formatScheduleTime(publication.scheduledFor, timeZone)} <span className="hint">({timeZoneLabel})</span>
                </dd>
              </div>
            )}
            {account && (
              <div>
                <dt>Conta</dt>
                <dd>{`@${account}`}</dd>
              </div>
            )}
            <div>
              <dt>Formato</dt>
              <dd>{PUBLICATION_FORMAT_LABELS[publication.format]}</dd>
            </div>
          </dl>
          {!checklist.ready && (
            <div className="alert warning" role="alert">
              <AlertTriangle size={14} aria-hidden /> {checklist.blockedReason} Sem isso, a publicação agendada não sai.
            </div>
          )}
        </>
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

      {scheduleForm}

      {!scheduling && (
        <div className="action-row">
          {waiting ? (
            <>
              <button type="button" className="btn small" onClick={() => setScheduling(true)} disabled={!canAct}>
                <CalendarClock size={14} aria-hidden /> Alterar horário
              </button>
              <button type="button" className="btn small" onClick={cancel} disabled={!canPublish || Boolean(busy)}>
                {busy === 'cancel' ? <Loader2 size={14} className="spin" aria-hidden /> : <X size={14} aria-hidden />} Cancelar agendamento
              </button>
              <button type="button" className="btn ghost small" onClick={publish} disabled={!canAct}>
                <Send size={14} aria-hidden /> Publicar agora
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn primary small"
                onClick={publish}
                disabled={!canAct}
                aria-describedby={`publish-reason-${contentId}`}
              >
                {running || busy === 'publish' ? (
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
              {!running && (
                <button type="button" className="btn small" onClick={() => setScheduling(true)} disabled={!canAct}>
                  <CalendarClock size={14} aria-hidden /> {publication?.status === 'failed' ? 'Reagendar' : 'Agendar'}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {!running && !waiting && checklist.blockedReason && (
        <p className="hint" id={`publish-reason-${contentId}`}>
          {checklist.blockedReason}
        </p>
      )}
      {waiting && !canPublish && <p className="hint">Somente proprietários e administradores podem alterar ou cancelar o agendamento.</p>}
      {running && <p className="hint">Você pode continuar usando a página enquanto publicamos.</p>}
    </section>
  );
}
