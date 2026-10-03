// Preventive renewal of Instagram tokens. Never waits for a token to expire:
// a connected account whose token expires within the renewal window is
// renewed with verifyAccount() — the same code as the "Verificar" button
// (checks the token belongs to the account, refreshes it, stores it encrypted
// with the same key, updates the expiry).
//
// Failures:
//  - the token is no longer valid / permission removed / account not
//    eligible: verifyAccount() already marked the account "needs_reauth"
//    (scheduled publications then fail with "reconnect");
//  - transient (Meta or network): counted and tried again after the retry
//    interval; when it keeps failing this close to the expiry, the account
//    asks for a new connection instead of expiring silently.
// Connected accounts already past their expiry are marked "needs_reauth".
// Tokens never appear in logs or in what this returns.

import { errorSummary, REAUTH_CODES, type PublishingErrorCode } from '@/lib/publishing/errors';
import { verifyAccount, type PublishingDeps } from '@/lib/publishing/service';
import type { SocialAccount } from '@/lib/publishing/types';
import { SCHEDULER_POLICY } from './types';

export type RenewalDeps = {
  publishing: PublishingDeps;
  claimRenewals(): Promise<SocialAccount[]>;
  expireAccounts(): Promise<number>;
  recordRenewalFailure(account: SocialAccount, failure: { failures: number; giveUp: boolean }): Promise<unknown>;
  log(event: 'renewal', entry: Record<string, string | number | boolean | null>): void;
  now(): Date;
};

export type RenewalSummary = { renewed: number; failed: number; expired: number };

/** Whether a transient failure this close to the expiry should ask for a new connection. */
export function shouldGiveUpRenewal(expiresAt: string | null, now: Date): boolean {
  if (!expiresAt) return false;
  return new Date(expiresAt).getTime() - now.getTime() <= SCHEDULER_POLICY.renewalGiveUpMs;
}

export async function renewTokens(deps: RenewalDeps): Promise<RenewalSummary> {
  const summary: RenewalSummary = { renewed: 0, failed: 0, expired: 0 };
  summary.expired = await deps.expireAccounts();

  const accounts = await deps.claimRenewals();
  // One at a time: few accounts, and the platform rate-limits per app.
  for (const account of accounts) {
    const started = deps.now().getTime();
    const base = { accountId: account.id, organizationId: account.organizationId, platform: account.platform, previousExpiresAt: account.expiresAt };
    const result = await verifyAccount(account, deps.publishing);
    if (result.ok) {
      if (result.refreshed) summary.renewed++;
      deps.log('renewal', { ...base, result: result.refreshed ? 'renewed' : 'verified', expiresAt: result.account.expiresAt, durationMs: deps.now().getTime() - started });
      continue;
    }

    summary.failed++;
    const permanent = REAUTH_CODES.includes(result.code) || result.code === ('account_disconnected' satisfies PublishingErrorCode);
    if (permanent) {
      deps.log('renewal', { ...base, result: 'reauth_required', errorCode: result.code, durationMs: deps.now().getTime() - started });
      continue;
    }
    const failures = account.tokenRefreshFailures + 1;
    const giveUp = shouldGiveUpRenewal(account.expiresAt, deps.now());
    try {
      await deps.recordRenewalFailure(account, { failures, giveUp });
    } catch (error) {
      console.error('[scheduler] could not record the renewal failure', errorSummary(error));
    }
    deps.log('renewal', { ...base, result: giveUp ? 'reauth_required' : 'retry_later', errorCode: result.code, failures, durationMs: deps.now().getTime() - started });
  }
  return summary;
}
