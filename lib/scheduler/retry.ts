// Automatic retry of scheduled publications: only transient failures, with
// exponential backoff and a hard limit. Pure (the worker passes the clock and
// the random source).
//
// Attempts: 1 (at the scheduled time) → +2 min → +10 min → +30 min, each delay
// ±20 % (several publications failing together do not come back together).
// After the 4th attempt the publication is "failed".

import type { PublishingErrorCode } from '@/lib/publishing/errors';

export const MAX_ATTEMPTS = 4;

/** Delay after attempt n (index n - 1). */
export const RETRY_DELAYS_MS = [2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000] as const;

export const RETRY_JITTER = 0.2;

/**
 * Failures worth trying again by themselves: the platform or the network
 * hiccupped (timeout, Meta 5xx/temporary codes, image not downloaded, app
 * throttling, container not ready/expired). Everything else is permanent:
 * token, permission, restricted account, invalid image/caption, readiness,
 * the daily publishing limit — retrying would not change the answer.
 */
export const TRANSIENT_CODES: readonly PublishingErrorCode[] = ['timeout', 'meta_error', 'media_unreachable', 'rate_limited', 'unexpected'];

/**
 * Whether a failure is transient. `retryable` is the platform adapter's own
 * judgement (lib/publishing/adapters): both must agree.
 */
export function isTransientFailure(code: PublishingErrorCode, retryable: boolean): boolean {
  return retryable && TRANSIENT_CODES.includes(code);
}

/**
 * When to try again after attempt number `attempts` failed with a transient
 * error, or null when no attempt is left. `random` in [0, 1).
 */
export function nextRetryAt(attempts: number, now: Date, random: () => number = Math.random): Date | null {
  if (!Number.isInteger(attempts) || attempts < 1 || attempts >= MAX_ATTEMPTS) return null;
  const base = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1];
  const factor = 1 + (random() * 2 - 1) * RETRY_JITTER;
  return new Date(now.getTime() + Math.round(base * factor));
}

/** The retry decision for one failed attempt: a time, or null (final failure). */
export function retryDecision({
  attempts,
  code,
  retryable,
  now,
  random,
}: {
  attempts: number;
  code: PublishingErrorCode;
  retryable: boolean;
  now: Date;
  random?: () => number;
}): Date | null {
  return isTransientFailure(code, retryable) ? nextRetryAt(attempts, now, random) : null;
}
