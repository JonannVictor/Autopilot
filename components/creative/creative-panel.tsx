'use client';

// The creative of one piece on /content: the image (or its state), its
// versions, the review actions and the "ready to publish" checklist.
//
// Generation runs on the server in the background (POST /api/creatives
// answers 202): this panel only polls the version's state and refreshes the
// page when it is done, so the rest of the page stays usable — and a reload
// shows the version still generating, because the state is in the database.

import { AlertTriangle, CheckCircle2, Circle, ImageIcon, Loader2, RefreshCw, RotateCcw, Sparkles, Type, Wand2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState } from 'react';
import { approveCreativeAction, chooseCreativeAction, reopenCreativeAction } from '@/app/(app)/content/creative-actions';
import { FormAlert } from '@/components/auth/form-parts';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { formatDateTime } from '@/components/strategy/strategy-view';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import { creativeErrorMessage, fallbackLabel } from '@/lib/creative/errors';
import { presetForFormat } from '@/lib/creative/presets';
import type { PublishingReadiness } from '@/lib/creative/readiness';
import type { CreativeQuality, CreativeView } from '@/lib/creative/types';
import { readCreativeState, startCreative } from './creative-client';
import { FrameCarousel } from './frame-carousel';

const POLL_MS = 3000;

export type CreativePanelProps = {
  contentId: string;
  format: string;
  /** Screens of the current story script (3 = sequence, 1 otherwise). */
  storyScreens?: number;
  /** The format has a creative preset (carousel does not). */
  supported: boolean;
  versions: CreativeView[];
  readiness: PublishingReadiness;
  /** Generate, regenerate, recompose and choose the version (every member). */
  canGenerate: boolean;
  /** Approve the creative and withdraw the approval (owner/admin). */
  canApprove: boolean;
};

type Action = (state: FormState, formData: FormData) => Promise<FormState>;

const QUALITY_LABELS: Record<string, string> = { medium: 'rápido', high: 'alta qualidade' };

function formatCost(value: number | null): string | null {
  if (value === null) return null;
  return `US$ ${value.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`;
}

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function ActionForm({ id, action, creativeId, children, tone = '' }: { id: string; action: Action; creativeId: string; children: React.ReactNode; tone?: string }) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(action, initialFormState);
  return (
    <form id={`${id}-${creativeId}`} action={dispatch} className="creative-action-form">
      <input type="hidden" name="creative_id" value={creativeId} />
      <button type="submit" className={`btn small ${tone}`} disabled={pending}>
        {pending ? <Loader2 size={14} className="spin" aria-hidden /> : null}
        {children}
      </button>
      {state.error && <FormAlert state={state} />}
    </form>
  );
}

export function CreativePanel({ contentId, format, storyScreens = 1, supported, versions, readiness, canGenerate, canApprove }: CreativePanelProps) {
  const router = useRouter();
  const preset = presetForFormat(format);
  const serverGenerating = versions.find((version) => version.status === 'generating') ?? null;
  const current = versions.find((version) => version.isCurrent) ?? null;
  const latest = versions.at(-1) ?? null;

  const [started, setStarted] = useState<{ id: string; at: number } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // Generation that creates new images (and costs) waits for confirmation:
  // a stray click on "Regenerar" must not spend money on its own.
  const [confirming, setConfirming] = useState<{ quality: CreativeQuality; sourceCreativeId: string | null; title: string; message: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Once the version the user started is finished in the page data, the server state takes over.
  const startedPending = started && !versions.some((version) => version.id === started.id && version.status !== 'generating') ? started : null;
  const generatingId = serverGenerating?.id ?? startedPending?.id ?? null;
  const generatingSince = serverGenerating ? new Date(serverGenerating.createdAt).getTime() : (startedPending?.at ?? now);
  const selected = versions.find((version) => version.id === selectedId) ?? (generatingId ? null : (current ?? latest));
  const showGenerating = Boolean(generatingId) && (selectedId === null || selectedId === generatingId);

  // Poll the generating version; when it finishes, the page is refreshed with its result.
  useEffect(() => {
    if (!generatingId) return;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      try {
        const state = await readCreativeState(generatingId, controller.signal);
        if (!state.ok || state.status === 'generating') return;
        clearInterval(timer);
        setSelectedId(generatingId);
        setStarted(null);
        router.refresh();
      } catch {
        // Network hiccup or unmount: the next tick tries again.
      }
    }, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [generatingId, router]);

  // Elapsed time while generating.
  useEffect(() => {
    if (!generatingId) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [generatingId]);

  async function start(quality: CreativeQuality, sourceCreativeId: string | null = null) {
    setStarting(true);
    setStartError(null);
    const outcome = await startCreative({ contentId, quality, sourceCreativeId });
    setStarting(false);
    if (!outcome.ok) {
      setStartError(outcome.message);
      // Someone else started one meanwhile: show it.
      if (outcome.code === 'already_generating') router.refresh();
      return;
    }
    setNow(Date.now());
    setStarted({ id: outcome.creativeId, at: Date.now() });
    setSelectedId(outcome.creativeId);
    router.refresh();
  }

  if (!supported || !preset) {
    return (
      <section className="creative-panel" aria-label="Criativo">
        <div className="creative-frame ratio-4x5 creative-empty">
          <ImageIcon size={22} aria-hidden />
          <p className="hint">Este formato ainda não tem criativo automático.</p>
        </div>
      </section>
    );
  }

  const ratio = preset.aspectRatio === '9:16' ? 'ratio-9x16' : 'ratio-4x5';
  const busy = starting || Boolean(generatingId);

  return (
    <section className="creative-panel" aria-label="Criativo">
      <div className={`creative-frame ${ratio}${showGenerating ? ' is-generating' : ''}`} aria-live="polite" aria-busy={showGenerating}>
        {showGenerating ? (
          <div className="creative-generating">
            <Loader2 size={22} className="spin" aria-hidden />
            <strong>Gerando criativo…</strong>
            <span className="hint" suppressHydrationWarning>
              {formatElapsed(now - generatingSince)} · costuma levar menos de 1 minuto. Você pode continuar usando a página.
            </span>
            <div className="progress indeterminate" aria-hidden>
              <span />
            </div>
          </div>
        ) : !selected ? (
          <div className="creative-empty">
            <ImageIcon size={24} aria-hidden />
            <strong>Sem criativo</strong>
            <span className="hint">{preset.label}</span>
            {canGenerate && (
              <button type="button" className="btn small primary" onClick={() => start('standard')} disabled={busy}>
                <Wand2 size={14} aria-hidden /> Gerar criativo
              </button>
            )}
          </div>
        ) : selected.status === 'failed' ? (
          <div className="creative-empty creative-failed" role="alert">
            <AlertTriangle size={22} aria-hidden />
            <strong>Falha no criativo v{selected.version}</strong>
            <span className="hint">{creativeErrorMessage(selected.errorCode)}</span>
            {canGenerate && (
              <button type="button" className="btn small" onClick={() => start('standard')} disabled={busy}>
                <RefreshCw size={14} aria-hidden /> Gerar novamente
              </button>
            )}
          </div>
        ) : selected.previewUrl ? (
          selected.frames.length > 1 ? (
            // Story sequence: carousel of the screens, in publish order.
            <FrameCarousel key={selected.id} frames={selected.frames} version={selected.version} />
          ) : (
            <a href={selected.imageUrl ?? selected.previewUrl} target="_blank" rel="noopener noreferrer" className="creative-image" title="Abrir em tamanho real">
              {/* Signed URL of a private bucket: served as is (no image optimizer). */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={selected.previewUrl} alt={`Criativo v${selected.version}`} width={selected.width ?? undefined} height={selected.height ?? undefined} loading="lazy" decoding="async" />
            </a>
          )
        ) : (
          <div className="creative-empty">
            <ImageIcon size={22} aria-hidden />
            <span className="hint">Imagem indisponível agora. Recarregue a página.</span>
          </div>
        )}
      </div>

      {selected && !showGenerating && selected.status !== 'failed' && (
        <div className="creative-meta">
          <div className="creative-tags">
            <strong>Criativo v{selected.version}</strong>
            {selected.isCurrent && <span className="pill">Atual</span>}
            {selected.status === 'approved' ? (
              <span className="pill tone-success">
                <CheckCircle2 size={12} aria-hidden /> Aprovado
              </span>
            ) : (
              <span className="pill">Aguardando aprovação</span>
            )}
            {selected.stale && (
              <span className="pill tone-warning" title="O texto do conteúdo (título, roteiro ou CTA) mudou depois deste criativo.">
                <AlertTriangle size={12} aria-hidden /> Texto desatualizado
              </span>
            )}
            {selected.logoOutdated && (
              <span className="pill tone-warning" title="A logo do Brand Brain mudou depois deste criativo.">
                <AlertTriangle size={12} aria-hidden /> Logo desatualizada
              </span>
            )}
          </div>
          {selected.stale && storyScreens > selected.frames.length && (
            <p className="hint">
              O roteiro atual tem {storyScreens} telas, mas este criativo foi feito com o texto anterior ({selected.frames.length}{' '}
              {selected.frames.length === 1 ? 'tela' : 'telas'}). Recomponha com o texto atual para gerar as {storyScreens} telas na ordem de publicação.
            </p>
          )}
          <p className="hint creative-origin">
            {selected.recomposedFrom ? `Recomposto da v${selected.recomposedFrom}` : selected.model}
            {selected.quality && !selected.recomposedFrom ? ` · ${QUALITY_LABELS[selected.quality] ?? selected.quality}` : ''}
            {formatCost(selected.costUsd) ? ` · ${formatCost(selected.costUsd)}` : ''}
            {selected.approvedAt ? ` · aprovado em ${formatDateTime(selected.approvedAt)}` : ''}
          </p>
          {selected.fallbacks.length > 0 && (
            <details className="creative-fallbacks">
              <summary>
                {selected.fallbacks.length} {selected.fallbacks.length === 1 ? 'ajuste automático' : 'ajustes automáticos'}
              </summary>
              <ul className="plain-list">
                {selected.fallbacks.map((code) => (
                  <li key={code}>{fallbackLabel(code)}</li>
                ))}
              </ul>
            </details>
          )}

          <div className="action-row creative-actions">
            {canGenerate && !selected.isCurrent && selected.status === 'ready' && (
              <ActionForm id="creative-choose" action={chooseCreativeAction} creativeId={selected.id} tone="primary">
                Usar este
              </ActionForm>
            )}
            {canApprove && selected.isCurrent && selected.status === 'ready' && !selected.stale && (
              <ActionForm id="creative-approve" action={approveCreativeAction} creativeId={selected.id} tone="primary">
                <CheckCircle2 size={14} aria-hidden /> Aprovar criativo
              </ActionForm>
            )}
            {canApprove && selected.status === 'approved' && (
              <ActionForm id="creative-reopen" action={reopenCreativeAction} creativeId={selected.id}>
                <RotateCcw size={14} aria-hidden /> Retirar aprovação
              </ActionForm>
            )}
            {canGenerate && (selected.stale || selected.logoOutdated) && (
              <button
                type="button"
                className="btn small"
                onClick={() =>
                  storyScreens > 1
                    ? setConfirming({
                        quality: 'standard',
                        sourceCreativeId: selected.id,
                        title: 'Recompor gerando imagens novas?',
                        message: `A sequência tem ${storyScreens} telas, então recompor gera uma imagem nova para cada tela e tem custo de geração. A versão atual continua no histórico.`,
                      })
                    : void start('standard', selected.id)
                }
                disabled={busy}
                title={
                  storyScreens > 1
                    ? 'Aplica o texto atual do conteúdo e a logo atual da marca gerando uma imagem nova para cada tela da sequência (tem custo de geração).'
                    : 'Aplica o texto atual do conteúdo e a logo atual da marca sobre a mesma imagem, sem gerar outra (sem custo).'
                }
              >
                <Type size={14} aria-hidden /> {selected.stale ? 'Recompor com o texto atual' : 'Recompor com a logo atual'}
              </button>
            )}
          </div>
        </div>
      )}

      {canGenerate && (selected || generatingId) && (
        <div className="action-row creative-regenerate">
          <button
            type="button"
            className="btn small"
            onClick={() =>
              setConfirming({
                quality: 'standard',
                sourceCreativeId: null,
                title: 'Regenerar o criativo?',
                message: `Isso gera ${storyScreens > 1 ? `${storyScreens} imagens novas, uma para cada tela` : 'uma imagem nova'} e tem custo de geração${selected?.costUsd ? ` (a versão atual custou ${formatCost(selected.costUsd)})` : ''}. A versão atual continua no histórico.`,
              })
            }
            disabled={busy}
          >
            <RefreshCw size={14} aria-hidden /> Regenerar
          </button>
          <button
            type="button"
            className="btn small ghost"
            onClick={() =>
              setConfirming({
                quality: 'high',
                sourceCreativeId: null,
                title: 'Gerar em alta qualidade?',
                message: `Isso gera ${storyScreens > 1 ? `${storyScreens} imagens novas, uma para cada tela` : 'uma imagem nova'} com o modelo de maior qualidade (mais lento e mais caro). A versão atual continua no histórico.`,
              })
            }
            disabled={busy}
            title="Usa o modelo de maior qualidade (mais lento)."
          >
            <Sparkles size={14} aria-hidden /> Alta qualidade
          </button>
        </div>
      )}
      {startError && (
        <div className="alert error" role="alert">
          {startError}
        </div>
      )}

      {versions.length > 1 && (
        <div className="creative-versions" role="group" aria-label="Histórico de criativos">
          {versions.map((version) => {
            const isSelected = showGenerating ? version.id === generatingId : version.id === selected?.id;
            return (
              <button
                key={version.id}
                type="button"
                className={`creative-thumb ${ratio}${isSelected ? ' selected' : ''}`}
                onClick={() => setSelectedId(version.id)}
                aria-pressed={isSelected}
                title={`Criativo v${version.version}${version.isCurrent ? ' (atual)' : ''}`}
              >
                {version.previewUrl && version.status !== 'failed' ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={version.previewUrl} alt="" loading="lazy" decoding="async" />
                ) : version.status === 'generating' ? (
                  <Loader2 size={14} className="spin" aria-hidden />
                ) : (
                  <AlertTriangle size={14} aria-hidden />
                )}
                <span className="creative-thumb-label">
                  v{version.version}
                  {version.status === 'approved' ? ' ✓' : version.isCurrent ? ' •' : ''}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirming !== null}
        title={confirming?.title ?? ''}
        message={confirming?.message}
        confirmLabel="Gerar"
        pending={starting}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          if (!confirming) return;
          const { quality, sourceCreativeId } = confirming;
          setConfirming(null);
          void start(quality, sourceCreativeId);
        }}
      />

      <ReadinessList readiness={readiness} />
    </section>
  );
}

function ReadinessList({ readiness }: { readiness: PublishingReadiness }) {
  return (
    <div className={`readiness${readiness.ready ? ' is-ready' : ''}`}>
      <div className="readiness-title">
        {readiness.ready ? (
          <>
            <CheckCircle2 size={14} aria-hidden /> Pronto para publicação
          </>
        ) : (
          'Para ficar pronto para publicação'
        )}
      </div>
      <ul className="readiness-list">
        {readiness.checks.map((check) => (
          <li key={check.key} className={check.ok ? 'ok' : 'missing'}>
            {check.ok ? <CheckCircle2 size={13} aria-hidden /> : <Circle size={13} aria-hidden />} {check.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
