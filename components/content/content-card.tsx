'use client';

// One piece of content on /content. A client component fed with the piece's
// data only once (the editor reuses it): rendering the card on the server
// would send its whole element tree, plus the text again for the editor, in
// the page's RSC payload. The heavy parts (editor, confirmation dialogs,
// history records) are mounted when the user opens them; `expanded` (the
// piece opened with ?item=) renders them on the server too, which is also how
// browsers without JavaScript edit.

import { AlertTriangle, Archive, CalendarDays, CheckCircle2, ChevronDown, Undo2 } from 'lucide-react';
import { formatDateTime } from '@/components/strategy/strategy-view';
import { FORMAT_ICONS, pillarStyle } from '@/components/ui/visuals';
import { CONTENT_FORMAT_LABELS, OBJECTIVE_LABELS, type ContentFormat } from '@/lib/content/constants';
import type { ContentItemHistory, ContentVersionSummary } from '@/lib/content/repository';
import { approvalBlockers, isApproved } from '@/lib/content/review';
import type { ContentItem } from '@/lib/content/types';
import { CreativePanel } from '@/components/creative/creative-panel';
import type { PublishingReadiness } from '@/lib/creative/readiness';
import type { CreativeView } from '@/lib/creative/types';
import { PublishPanel } from '@/components/publishing/publish-panel';
import type { PublicationView } from '@/lib/publishing/types';
import type { PublishChecklist } from '@/lib/publishing/validation';
import { DraftActions, type ServiceOption } from './draft-actions';
import { archivePublishedContentAction, unarchivePublishedContentAction } from '@/app/(app)/content/actions';
import { useActionState } from 'react';
import { FormAlert } from '@/components/auth/form-parts';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { parseStoryScreens, STORY_SCREEN_ROLES } from '@/lib/content/story';
import { formatPlannedDate, SCRIPT_LABELS, STATUS_LABELS } from './labels';
import { ContentHistory, ReopenButton } from './review-actions';

const FORMAT_LABEL: Record<string, string> = { ...CONTENT_FORMAT_LABELS, carousel: 'Carrossel' };

const NO_HISTORY: ContentVersionSummary = { count: 0, manualFields: [] };

/** What a card needs of a piece (no generation metadata besides the warnings). */
export type CardItem = Omit<ContentItem, 'generation' | 'strategyId' | 'approvedBy' | 'createdAt'> & { warnings: string[] };

export type ContentCardProps = {
  item: CardItem;
  serviceName: string | null;
  /** Position of its pillar in the active strategy (-1: not one of them), for the pillar color. */
  pillarIndex: number;
  /** The user may edit/delete it (a draft, and the role allows it). */
  editable: boolean;
  /** It may be rewritten by the AI (a draft of the active strategy). */
  regenerable: boolean;
  /** The active strategy's pillars (one list shared by every card). */
  pillars: string[];
  /** Active services (one list shared by every card). */
  services: ServiceOption[];
  /** The draft's service when it is no longer active. */
  ownService: ServiceOption | null;
  /** The user may approve drafts and reopen approved content (owner/admin). */
  canApprove: boolean;
  /** Size of its history and what people changed after the AI. */
  history: ContentVersionSummary | undefined;
  /** Display name of whoever approved it. */
  approverName: string | null;
  /** Opened from the URL (?item=): editor, dialogs and history come from the server, with this history. */
  expanded: ContentItemHistory | null;
  /** This piece opened from the URL. */
  focusHref: string;
  /** Its creative versions and "ready to publish" checklist. */
  creatives: { supported: boolean; versions: CreativeView[]; readiness: PublishingReadiness };
  /** The user may generate creatives and choose the version (every member). */
  canGenerateCreative: boolean;
  /** "Publicar no Instagram": checklist, live publication and scheduling context (null: the panel is not shown yet). */
  publishing: {
    checklist: PublishChecklist;
    publication: PublicationView | null;
    timeZone: string;
    timeZoneLabel: string;
    accountName: string | null;
    defaultScheduleAt: string;
  } | null;
  /** The user may publish (owner/admin). */
  canPublish: boolean;
};

export function ContentCard(props: ContentCardProps) {
  const { item, serviceName } = props;
  const format = item.format;
  const warnings = item.warnings;
  const { count, manualFields } = props.history ?? NO_HISTORY;
  const approved = isApproved(item.status);
  const expanded = props.expanded !== null;
  const FormatIcon = FORMAT_ICONS[format];
  const hasDetails = Boolean(item.topic || item.script || item.caption || item.cta || item.visualBrief || warnings.length > 0);
  // A published piece is final: it is no longer reopened for review (migration 0019).
  const published = props.publishing?.publication?.status === 'published';
  const reviewed = { id: item.id, updatedAt: item.updatedAt, title: item.title, format: item.format, plannedDate: item.plannedDate, pillar: item.pillar };

  return (
    <article id={`content-${item.id}`} className="card content-card" aria-labelledby={`content-${item.id}-title`}>
      <header className="content-card-head">
        <span className={`format-badge ${format}`}>{FORMAT_LABEL[format] ?? format}</span>
        {item.plannedDate && (
          <span className="content-date">
            <CalendarDays size={13} aria-hidden /> {formatPlannedDate(item.plannedDate)}
          </span>
        )}
        {manualFields.length > 0 && (
          <span className="pill edited-tag" title={`Alterado depois da IA: ${manualFields.join(', ')}`}>
            Editado manualmente
          </span>
        )}
        {published ? (
          <span className="pill tone-success ready-tag">
            <CheckCircle2 size={12} aria-hidden /> Publicado no Instagram
          </span>
        ) : (
          props.creatives.readiness.ready && (
            <span className="pill tone-success ready-tag">
              <CheckCircle2 size={12} aria-hidden /> Pronto para publicação
            </span>
          )
        )}
        <span className={`pill status-${item.status}`}>{STATUS_LABELS[item.status]}</span>
      </header>

      <div className="content-card-main">
        <CreativePanel
          contentId={item.id}
          format={format}
          storyScreens={format === 'story' ? parseStoryScreens(item.script).length : 1}
          supported={props.creatives.supported}
          versions={props.creatives.versions}
          readiness={props.creatives.readiness}
          canGenerate={props.canGenerateCreative}
          canApprove={props.canApprove}
        />
        <div className="content-card-column">
          <div className="content-card-body">
            {FormatIcon && (
              <span className={`content-format-icon ${format}`} aria-hidden>
                <FormatIcon size={18} />
              </span>
            )}
            <div className="content-card-text">
              <h3 id={`content-${item.id}-title`}>{item.title}</h3>
              {item.concept && <p className="content-concept">{item.concept}</p>}
              <div className="content-tags">
                {item.pillar && (
                  <span className="pill pillar-tag" style={pillarStyle(props.pillarIndex)}>
                    Pilar: {item.pillar}
                  </span>
                )}
                {item.objective && <span className="pill">{OBJECTIVE_LABELS[item.objective]}</span>}
                {serviceName && <span className="pill">Serviço: {serviceName}</span>}
                {warnings.length > 0 && (
                  <span className="pill tone-warning">
                    <AlertTriangle size={12} aria-hidden /> {warnings.length} {warnings.length === 1 ? 'aviso' : 'avisos'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {hasDetails && (
            <details className="content-details">
              <summary>
                Ver conteúdo completo <ChevronDown size={14} aria-hidden />
              </summary>
              <div className="content-details-body">
                {item.topic && (
                  <div className="content-text">
                    <div className="label">Tema</div>
                    <p>{item.topic}</p>
                  </div>
                )}
                {item.script &&
                  (format === 'story' && parseStoryScreens(item.script).length > 1 ? (
                    // Story sequence: each screen with its role, in publish order.
                    parseStoryScreens(item.script).map((screen, index) => (
                      <div className="content-text" key={index}>
                        <div className="label">
                          Tela {index + 1} · {STORY_SCREEN_ROLES[index] ?? 'Story'}
                        </div>
                        <p className="pre">{screen}</p>
                      </div>
                    ))
                  ) : (
                    <div className="content-text">
                      <div className="label">{SCRIPT_LABELS[format as ContentFormat] ?? 'Roteiro'}</div>
                      <p className="pre">{item.script}</p>
                    </div>
                  ))}
                {item.caption && (
                  <div className="content-text">
                    <div className="label">Legenda</div>
                    <p className="pre">{item.caption}</p>
                  </div>
                )}
                {item.cta && (
                  <div className="content-text">
                    <div className="label">CTA</div>
                    <p>{item.cta}</p>
                  </div>
                )}
                {item.visualBrief && (
                  <div className="content-text">
                    <div className="label">Direção visual</div>
                    <p>{item.visualBrief}</p>
                  </div>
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
              </div>
            </details>
          )}

          {approved && item.approvedAt && (
            <p className="approval-note">
              <CheckCircle2 size={14} aria-hidden /> Aprovado{props.approverName ? ` por ${props.approverName}` : ''} em {formatDateTime(item.approvedAt)}
            </p>
          )}

          {props.editable && (
            <DraftActions
              item={{
                ...reviewed,
                topic: item.topic,
                concept: item.concept,
                objective: item.objective,
                serviceId: item.serviceId,
                script: item.script,
                caption: item.caption,
                cta: item.cta,
                visualBrief: item.visualBrief,
              }}
              regenerable={props.regenerable}
              canApprove={props.canApprove}
              blockers={props.canApprove ? approvalBlockers(item) : []}
              pillars={props.pillars}
              services={props.services}
              ownService={props.ownService}
              expanded={expanded}
              fallbackHref={props.focusHref}
            />
          )}
          {!props.editable && item.status === 'draft' && <p className="hint">Somente leitura.</p>}
          {props.publishing && (
            <PublishPanel
              contentId={item.id}
              checklist={props.publishing.checklist}
              publication={props.publishing.publication}
              canPublish={props.canPublish}
              timeZone={props.publishing.timeZone}
              timeZoneLabel={props.publishing.timeZoneLabel}
              accountName={props.publishing.accountName}
              defaultScheduleAt={props.publishing.defaultScheduleAt}
            />
          )}

          {approved && (
            <div className="content-actions">
              {published ? (
                <>
                  <p className="hint">Publicado: este conteúdo é o registro do que foi ao ar e não pode mais ser reaberto para revisão.</p>
                  {props.canApprove && published && (
                    <PublishedArchiveForm contentId={item.id} mode="archive" />
                  )}
                  {props.canApprove && item.status === 'archived' && (
                    <PublishedArchiveForm contentId={item.id} mode="unarchive" />
                  )}
                </>
              ) : props.canApprove && item.status === 'approved' ? (
                <div className="action-row">
                  <ReopenButton item={reviewed} mounted={expanded} />
                </div>
              ) : (
                <p className="hint">Conteúdo aprovado não é editado diretamente. Para alterar, um proprietário ou administrador precisa reabri-lo para revisão.</p>
              )}
            </div>
          )}

          <ContentHistory contentId={item.id} count={count} manualFields={manualFields} initial={props.expanded} fallbackHref={props.focusHref} />
        </div>
      </div>
    </article>
  );
}


type PublishedArchiveFormProps = {
  contentId: string;
  mode: 'archive' | 'unarchive';
};

function PublishedArchiveForm({ contentId, mode }: PublishedArchiveFormProps) {
  const action = mode === 'archive' ? archivePublishedContentAction : unarchivePublishedContentAction;
  const [state, dispatch, pending] = useActionState(
    async (_previous: FormState, formData: FormData) => action(formData),
    initialFormState,
  );
  const isArchive = mode === 'archive';

  return (
    <form action={dispatch} className="action-row">
      <input type="hidden" name="content_id" value={contentId} />
      <button type="submit" className="btn small ghost" disabled={pending}>
        {isArchive ? <Archive size={14} aria-hidden /> : <Undo2 size={14} aria-hidden />}
        {pending ? (isArchive ? 'Arquivando…' : 'Desarquivando…') : isArchive ? 'Arquivar' : 'Desarquivar'}
      </button>
      <FormAlert state={state} />
    </form>
  );
}
