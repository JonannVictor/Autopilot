'use client';

// "Redes sociais" on /settings: the Instagram connection. Every member sees
// the status; owners/admins connect (the OAuth flow of
// /api/social/instagram/connect), verify and disconnect (Server Actions). No
// token ever reaches this component: only the account name and dates.
// "Insights desativados": the same OAuth flow again ("Reconectar Instagram")
// asks for the insights permission; the callback updates the same account.

import { AtSign, ChartColumn, CheckCircle2, Loader2, PlugZap, RefreshCw, TriangleAlert, Unplug } from 'lucide-react';
import { useActionState, useState } from 'react';
import { disconnectInstagramAction, verifyInstagramAction } from '@/app/(app)/settings/social-actions';
import { FormAlert } from '@/components/auth/form-parts';
import { formatDateTime } from '@/components/strategy/strategy-view';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import type { AccountMetricsStatusView } from '@/lib/insights/account-types';
import type { SocialAccountView, TokenState } from '@/lib/publishing/types';

const CONNECT_URL = '/api/social/instagram/connect';

type Props = {
  account: SocialAccountView;
  /** The daily account metrics collection (null: none yet). */
  accountMetrics?: AccountMetricsStatusView | null;
  /** Owner/admin. */
  canManage: boolean;
  /** The Meta app and the encryption key are configured in this environment. */
  configured: boolean;
};

const STATE_LABEL = { not_connected: 'Não conectado', connected: 'Conectado', action_required: 'Ação necessária' } as const;
const STATE_TONE = { not_connected: '', connected: 'tone-success', action_required: 'tone-warning' } as const;

const TOKEN_LABEL: Record<TokenState, string> = { valid: 'Token válido', renewal_due: 'Renovação necessária', reauth_required: 'Reautenticação necessária' };
const TOKEN_TONE: Record<TokenState, string> = { valid: 'tone-success', renewal_due: 'tone-warning', reauth_required: 'tone-warning' };

function tokenHint(account: SocialAccountView): string {
  const days = account.tokenDaysLeft;
  const left = days === null ? '' : days === 0 ? 'Expira hoje. ' : `Expira em ${days} ${days === 1 ? 'dia' : 'dias'}. `;
  if (account.tokenState === 'reauth_required') return 'Reconecte a conta: publicações agendadas não saem até lá.';
  if (account.tokenState === 'renewal_due') return `${left}O Autopilot renova o acesso automaticamente antes de expirar; nenhuma ação é necessária.`;
  return `${left}Renovado automaticamente quando faltarem 10 dias.`;
}

/** "Métricas da conta: ativas · última coleta …" / "pausadas — reconecte". */
function accountMetricsLine(view: AccountMetricsStatusView): string {
  if (view.state === 'paused') return 'Métricas da conta: pausadas — reconecte';
  return `Métricas da conta: ativas · ${view.lastCollectedAt ? `última coleta ${formatDateTime(view.lastCollectedAt)}` : 'primeira coleta às 06:00'}`;
}

export function SocialAccounts({ account, accountMetrics = null, canManage, configured }: Props) {
  const [verifyState, verify, verifying] = useActionState<FormState, FormData>(verifyInstagramAction, initialFormState);
  const [disconnectState, disconnect, disconnecting] = useActionState<FormState, FormData>(disconnectInstagramAction, initialFormState);
  const [confirming, setConfirming] = useState(false);
  const { state } = account;

  return (
    <div className="social-account" data-state={state}>
      <div className="social-account-head">
        <span className="social-account-icon" aria-hidden>
          <AtSign size={18} />
        </span>
        <div className="social-account-name">
          <strong>Instagram</strong>
          {account.accountName && state !== 'not_connected' && <span>{`@${account.accountName}`}</span>}
        </div>
        <span className={`pill ${STATE_TONE[state]}`}>
          {state === 'connected' ? <CheckCircle2 size={12} aria-hidden /> : state === 'action_required' ? <TriangleAlert size={12} aria-hidden /> : null}{' '}
          {STATE_LABEL[state]}
        </span>
      </div>

      {state !== 'not_connected' && (
        <dl className="social-account-facts">
          {account.lastVerifiedAt && (
            <div>
              <dt>Última verificação</dt>
              <dd>{formatDateTime(account.lastVerifiedAt)}</dd>
            </div>
          )}
          {account.expiresAt && (
            <div>
              <dt>Acesso válido até</dt>
              <dd>{formatDateTime(account.expiresAt)}</dd>
            </div>
          )}
          {account.tokenRefreshedAt && (
            <div>
              <dt>Última renovação</dt>
              <dd>{formatDateTime(account.tokenRefreshedAt)}</dd>
            </div>
          )}
        </dl>
      )}

      {account.tokenState && (
        <p className="token-state" id="instagram-token-state">
          <span className={`pill ${TOKEN_TONE[account.tokenState]}`}>{TOKEN_LABEL[account.tokenState]}</span>
          <span>{tokenHint(account)}</span>
        </p>
      )}

      {account.insights && (
        <div className="token-state" id="instagram-insights-state" data-insights={account.insights}>
          <span className={`pill ${account.insights === 'enabled' ? 'tone-success' : 'tone-warning'}`}>
            <ChartColumn size={12} aria-hidden /> {account.insights === 'enabled' ? 'Insights ativos' : 'Insights desativados'}
          </span>
          <span>{account.insightsMessage}</span>
          {account.insights === 'disabled' &&
            (canManage ? (
              configured && (
                <a className="btn primary small" href={CONNECT_URL} id="instagram-reconnect-insights">
                  <RefreshCw size={14} aria-hidden /> Reconectar Instagram
                </a>
              )
            ) : (
              <span className="hint">Peça a um proprietário ou administrador para reconectar.</span>
            ))}
        </div>
      )}

      {accountMetrics && state !== 'not_connected' && (
        <p className="hint" id="instagram-account-metrics-state" data-account-metrics={accountMetrics.state}>
          {accountMetricsLine(accountMetrics)}
        </p>
      )}

      {state === 'action_required' && account.message && (
        <div className="alert error" role="alert">
          {account.message}
        </div>
      )}

      {!configured && canManage && state !== 'connected' && (
        <div className="alert info" role="note">
          A integração com o Instagram ainda não está configurada neste ambiente.
        </div>
      )}

      {canManage ? (
        <div className="action-row">
          {state === 'not_connected' &&
            (configured ? (
              <a className="btn primary small" href={CONNECT_URL} id="instagram-connect">
                <PlugZap size={14} aria-hidden /> Conectar Instagram
              </a>
            ) : (
              <button type="button" className="btn primary small" disabled>
                <PlugZap size={14} aria-hidden /> Conectar Instagram
              </button>
            ))}
          {state === 'action_required' && configured && (
            <a className="btn primary small" href={CONNECT_URL} id="instagram-reconnect">
              <RefreshCw size={14} aria-hidden /> Reconectar
            </a>
          )}
          {state === 'connected' && (
            <form id="instagram-verify-form" action={verify}>
              <button type="submit" className="btn small" disabled={verifying || !configured}>
                {verifying ? <Loader2 size={14} className="spin" aria-hidden /> : <RefreshCw size={14} aria-hidden />} Acessar/Verificar
              </button>
            </form>
          )}
          {state !== 'not_connected' && (
            <form
              id="instagram-disconnect-form"
              action={disconnect}
              onSubmit={(event) => {
                // With JavaScript, a second click confirms; without it, the form posts directly.
                if (!confirming) {
                  event.preventDefault();
                  setConfirming(true);
                }
              }}
              className="action-row"
            >
              <button type="submit" className={`btn small ${confirming ? 'danger-solid' : 'danger'}`} disabled={disconnecting}>
                {disconnecting ? <Loader2 size={14} className="spin" aria-hidden /> : <Unplug size={14} aria-hidden />}{' '}
                {confirming ? 'Confirmar desconexão' : 'Desconectar'}
              </button>
              {confirming && (
                <button type="button" className="btn small ghost" onClick={() => setConfirming(false)} disabled={disconnecting}>
                  Cancelar
                </button>
              )}
            </form>
          )}
        </div>
      ) : (
        <p className="hint">Somente proprietários e administradores podem conectar, verificar ou desconectar contas.</p>
      )}
      {confirming && !disconnecting && state !== 'not_connected' && <p className="hint">Desconectar apaga o acesso guardado; publicações já feitas continuam no histórico.</p>}
      <FormAlert state={verifyState} />
      <FormAlert state={disconnectState} />
    </div>
  );
}
