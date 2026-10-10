// One scheduler run ("tick"), started by the internal endpoint every minute
// when the database says something is due. It decides what has to happen now
// and nothing else:
//  1. claim the due publications (atomic, see lock.ts): scheduled ones whose
//     time came, waiting retries, attempts whose lock went stale;
//  2. for each one, check readiness again with the Publishing Engine's own
//     checkPublishable() (content approved, current creative approved and up
//     to date, account connected, format, caption) — not ready: failed with
//     the reason, the platform is never called;
//  3. publish it with runPublication(), exactly as "Publicar agora" does,
//     adding only the retry policy for scheduled publications (retry.ts);
//  4. renew the tokens that are about to expire (token-renewal.ts);
//  5. collect the metrics that are due (lib/insights/collector.ts), within
//     its own budget: publishing never waits for it;
//  6. collect the daily account metrics that are due
//     (lib/insights/account-collector.ts), last and within its own budget.
// Framework-agnostic: every dependency is injected (tests use fakes).

import { creativeFingerprint } from '@/lib/creative/planner';
import type { Creative } from '@/lib/creative/types';
import type { ContentItem } from '@/lib/content/types';
import { runAccountMetricsPhase, type AccountMetricsDeps } from '@/lib/insights/account-collector';
import { runMetricsPhase, type MetricsDeps } from '@/lib/insights/collector';
import { errorSummary, PublishingError } from '@/lib/publishing/errors';
import { abandonPublication, checkPublishable, runPublication, type PublishingDeps, type RunPublicationResult } from '@/lib/publishing/service';
import type { Publication, SocialAccount } from '@/lib/publishing/types';
import { retryDecision } from './retry';
import { renewTokens, type RenewalDeps } from './token-renewal';
import { triggerFor, type ClaimedPublication, type TickSummary } from './types';

export type SchedulerDeps = Omit<RenewalDeps, 'log'> & {
  publishing: PublishingDeps;
  claimDue(): Promise<ClaimedPublication[]>;
  loadInputs(publication: Publication): Promise<{ item: ContentItem | null; creatives: Creative[]; account: SocialAccount | null }>;
  log(event: 'tick' | 'renewal', entry: Record<string, string | number | boolean | null>): void;
  random(): number;
  /** The metrics collection (absent or null: the platform adapter cannot read insights). */
  metrics?: MetricsDeps | null;
  /** The daily account metrics (absent or null: the platform adapter cannot read account insights). */
  accountMetrics?: AccountMetricsDeps | null;
};

type Outcome = RunPublicationResult['status'] | 'not_ready';

/** Runs one claimed publication through the Publishing Engine. Never throws. */
export async function processClaimed({ publication, claimedFrom }: ClaimedPublication, deps: SchedulerDeps): Promise<Outcome> {
  const trigger = triggerFor(claimedFrom);
  // Automatic retries are for scheduled publications; a stale "Publicar agora"
  // attempt is recovered once (its saved container is checked first).
  const retry = publication.scheduledFor
    ? (failure: { attempts: number; code: Parameters<typeof retryDecision>[0]['code']; retryable: boolean }) =>
        retryDecision({ ...failure, now: deps.now(), random: deps.random })
    : undefined;

  try {
    const { item, creatives, account } = await deps.loadInputs(publication);
    if (!item) {
      await abandonPublication(publication, 'not_found', trigger, deps.publishing);
      return 'not_ready';
    }
    const current = creatives.find((creative) => creative.isCurrent) ?? null;
    let plan;
    try {
      plan = checkPublishable({
        content: { id: item.id, status: item.status, format: item.format, caption: item.caption, fingerprint: creativeFingerprint(item) },
        creative: current,
        account,
        // This caller holds the row: nothing else is running.
        existing: null,
        now: deps.now().getTime(),
      });
    } catch (error) {
      if (!(error instanceof PublishingError)) throw error;
      await abandonPublication(publication, error.code, trigger, deps.publishing);
      return 'not_ready';
    }
    // The claim took the current creative and the organization's account; a change since then is not published.
    if (plan.creative.id !== publication.creativeId || plan.account.id !== publication.socialAccountId) {
      await abandonPublication(publication, 'content_changed', trigger, deps.publishing);
      return 'not_ready';
    }

    const result = await runPublication(
      { publication, plan, creativeOrigin: { provider: current?.provider ?? null, model: current?.model ?? null }, trigger, retry },
      deps.publishing,
    );
    return result.status;
  } catch (error) {
    // Our own side failed before the platform was called (reading the inputs):
    // a scheduled publication waits for a retry, otherwise it is failed.
    console.error('[scheduler] could not process a publication', errorSummary(error));
    const nextRetryAt = retry?.({ attempts: publication.attempts, code: 'unexpected', retryable: true }) ?? null;
    try {
      if (nextRetryAt) await deps.publishing.store.retryLater(publication, { code: 'unexpected', message: 'Falha temporária ao preparar a publicação.', nextRetryAt });
      else await abandonPublication(publication, 'unexpected', trigger, deps.publishing);
    } catch {
      // Left "publishing": the lock goes stale and the next tick takes it over.
    }
    return nextRetryAt ? 'retry_scheduled' : 'failed';
  }
}

/** One run: due publications (in parallel), then token renewal, then publication metrics, then account metrics. Logs one summary line. */
export async function runSchedulerTick(deps: SchedulerDeps): Promise<TickSummary> {
  const started = deps.now().getTime();
  const summary: TickSummary = {
    claimed: 0,
    published: 0,
    failed: 0,
    retryScheduled: 0,
    uncertain: 0,
    notReady: 0,
    renewed: 0,
    renewalFailed: 0,
    expired: 0,
    metricsClaimed: 0,
    metricsCollected: 0,
    metricsRetryScheduled: 0,
    metricsPaused: 0,
    metricsReleased: 0,
    accountMetricsClaimed: 0,
    accountMetricsCollected: 0,
    accountMetricsRetryScheduled: 0,
    accountMetricsPaused: 0,
    accountMetricsReleased: 0,
    durationMs: 0,
  };

  try {
    const claimed = await deps.claimDue();
    summary.claimed = claimed.length;
    const outcomes = await Promise.all(claimed.map((job) => processClaimed(job, deps)));
    for (const outcome of outcomes) {
      if (outcome === 'published') summary.published++;
      else if (outcome === 'failed') summary.failed++;
      else if (outcome === 'retry_scheduled') summary.retryScheduled++;
      else if (outcome === 'uncertain') summary.uncertain++;
      else summary.notReady++;
    }
  } catch (error) {
    console.error('[scheduler] claim failed', errorSummary(error));
  }

  try {
    const renewal = await renewTokens({ ...deps, log: (event, entry) => deps.log(event, entry) });
    summary.renewed = renewal.renewed;
    summary.renewalFailed = renewal.failed;
    summary.expired = renewal.expired;
  } catch (error) {
    console.error('[scheduler] token renewal failed', errorSummary(error));
  }

  if (deps.metrics) {
    try {
      const metrics = await runMetricsPhase(deps.metrics);
      summary.metricsClaimed = metrics.claimed;
      summary.metricsCollected = metrics.collected;
      summary.metricsRetryScheduled = metrics.retryScheduled;
      summary.metricsPaused = metrics.paused;
      summary.metricsReleased = metrics.released;
    } catch (error) {
      console.error('[scheduler] metrics collection failed', errorSummary(error));
    }
  }

  if (deps.accountMetrics) {
    try {
      const account = await runAccountMetricsPhase(deps.accountMetrics);
      summary.accountMetricsClaimed = account.claimed;
      summary.accountMetricsCollected = account.collected;
      summary.accountMetricsRetryScheduled = account.retryScheduled;
      summary.accountMetricsPaused = account.paused;
      summary.accountMetricsReleased = account.released;
    } catch (error) {
      console.error('[scheduler] account metrics collection failed', errorSummary(error));
    }
  }

  summary.durationMs = deps.now().getTime() - started;
  deps.log('tick', { ...summary });
  return summary;
}
