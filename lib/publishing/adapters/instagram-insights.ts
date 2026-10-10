// Reading Instagram insights (Etapa 4.1: permission + spike; no collection
// yet). What the adapter's insight calls answer is parsed here, and their
// failures are sorted into a few categories with our own messages. Names of
// metrics and permissions come from ./instagram-catalog.
//
// A platform's message is kept only after sanitizePlatformMessage() (no URL,
// no token-like string, short) and only on the error object, never in a log
// entry or in the database: what is logged is the category and Meta's numbers.

import type { PlatformErrorDetail } from '../errors';
import { INSIGHTS_PERMISSION, type MetricStatus } from './instagram-catalog';

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?[0-9]+(\.[0-9]+)?$/.test(value)) return Number(value);
  return null;
}

// -----------------------------------------------------------------------------
// Answers
// -----------------------------------------------------------------------------

/** One metric of an insights answer: a single number, plus its breakdown when one was asked for. */
export type InsightValue = {
  name: string;
  period: string | null;
  /** total_value.value, or the sum of `values` (a lifetime metric has exactly one). null: no number. */
  value: number | null;
  /** dimension value → number (e.g. navigation: tap_forward → 12). */
  breakdown: Record<string, number> | null;
};

/** Parses GET /<id>/insights: {data: [{name, period, values: [{value}]} | {name, period, total_value: {value, breakdowns}}]}. */
export function parseInsights(json: unknown): InsightValue[] {
  const data = isRecord(json) && Array.isArray(json.data) ? json.data.filter(isRecord) : [];
  return data.flatMap((item): InsightValue[] => {
    const name = typeof item.name === 'string' && /^[a-z_]{1,64}$/.test(item.name) ? item.name : null;
    if (!name) return [];
    const period = typeof item.period === 'string' ? item.period.slice(0, 40) : null;

    let value: number | null = null;
    let breakdown: Record<string, number> | null = null;
    if (isRecord(item.total_value)) {
      value = finiteNumber(item.total_value.value);
      const breakdowns = Array.isArray(item.total_value.breakdowns) ? item.total_value.breakdowns.filter(isRecord) : [];
      for (const group of breakdowns) {
        const results = Array.isArray(group.results) ? group.results.filter(isRecord) : [];
        for (const result of results) {
          const keys = Array.isArray(result.dimension_values) ? result.dimension_values.filter((v): v is string => typeof v === 'string') : [];
          const number = finiteNumber(result.value);
          if (keys.length === 0 || number === null) continue;
          breakdown ??= {};
          breakdown[keys.join('.').slice(0, 80)] = number;
        }
      }
    } else if (Array.isArray(item.values)) {
      const numbers = item.values.filter(isRecord).map((entry) => finiteNumber(entry.value));
      if (numbers.length > 0 && numbers.every((n) => n !== null)) value = (numbers as number[]).reduce((sum, n) => sum + n, 0);
    }
    return [{ name, period, value, breakdown }];
  });
}

/** GET /me?fields=followers_count,follows_count,media_count. */
export type AccountCounts = { followersCount: number | null; followsCount: number | null; mediaCount: number | null };

export function parseAccountCounts(json: unknown): AccountCounts {
  const record = isRecord(json) && Array.isArray(json.data) && isRecord(json.data[0]) ? json.data[0] : isRecord(json) ? json : {};
  return {
    followersCount: finiteNumber(record.followers_count),
    followsCount: finiteNumber(record.follows_count),
    mediaCount: finiteNumber(record.media_count),
  };
}

/** A media of the account as listed by GET /<IG_ID>/media or /stories (read only). */
export type MediaSummary = { id: string; mediaType: string | null; mediaProductType: string | null; timestamp: string | null };

export function parseMediaList(json: unknown): MediaSummary[] {
  const data = isRecord(json) && Array.isArray(json.data) ? json.data.filter(isRecord) : [];
  return data.flatMap((item) => {
    const id = typeof item.id === 'string' && /^[0-9]{1,32}$/.test(item.id) ? item.id : null;
    if (!id) return [];
    const text = (key: string) => (typeof item[key] === 'string' ? (item[key] as string).slice(0, 40) : null);
    return [{ id, mediaType: text('media_type'), mediaProductType: text('media_product_type'), timestamp: text('timestamp') }];
  });
}

// -----------------------------------------------------------------------------
// Failures
// -----------------------------------------------------------------------------

export const INSIGHTS_ERROR_CATEGORIES = [
  'missing_permission',
  'token_invalid',
  'insufficient_audience',
  'media_unavailable',
  'metric_unsupported',
  'rate_limited',
  'temporary',
  'unknown',
] as const;
export type InsightsErrorCategory = (typeof INSIGHTS_ERROR_CATEGORIES)[number];

export const INSIGHTS_ERROR_MESSAGES: Record<InsightsErrorCategory, string> = {
  missing_permission: 'O Instagram não autorizou a leitura de Insights. Reconecte o Instagram e permita a análise de desempenho.',
  token_invalid: 'O acesso ao Instagram expirou ou foi revogado. Reconecte a conta em Configurações.',
  insufficient_audience: 'Ainda não há visualizações suficientes para o Instagram mostrar os números desta publicação.',
  media_unavailable: 'A publicação não está mais disponível no Instagram (apagada, arquivada ou um story expirado).',
  metric_unsupported: 'O Instagram não oferece esta métrica para este tipo de publicação.',
  rate_limited: 'O Instagram limitou as consultas desta conta por enquanto. Tentaremos mais tarde.',
  temporary: 'O Instagram não respondeu agora. Tentaremos mais tarde.',
  unknown: 'Não foi possível ler o desempenho desta publicação.',
};

/**
 * Words of a platform message that identify a case Meta reports with a shared
 * code (e.g. #10 is both "permission" and "not enough viewers"). Only this
 * label is kept, never the text.
 */
export type PlatformHint = NonNullable<PlatformErrorDetail['hint']>;

export function platformHintOf(message: unknown): PlatformHint | undefined {
  if (typeof message !== 'string') return undefined;
  if (/not enough viewers/i.test(message)) return 'not_enough_viewers';
  if (/does not exist|cannot be loaded|unsupported get request|object .* not found/i.test(message)) return 'object_missing';
  if (/metric|must be one of the following values/i.test(message)) return 'invalid_metric';
  return undefined;
}

/** Sorts a failed insights call by Meta's numbers (and the hint for shared codes). */
export function classifyInsightsError(detail: PlatformErrorDetail): InsightsErrorCategory {
  const { code, subcode, status, hint } = detail;
  if (code === 190 || code === 102 || code === 463 || code === 467) return 'token_invalid';
  if (code === 10 && hint === 'not_enough_viewers') return 'insufficient_audience';
  if (code === 10 || (code !== undefined && code >= 200 && code < 300)) return 'missing_permission';
  // 80002: the Instagram business use case rate limit (X-Business-Use-Case-Usage).
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80002 || subcode === 2207042) return 'rate_limited';
  if (code === 100 && (subcode === 33 || hint === 'object_missing')) return 'media_unavailable';
  if (code === 100) return 'metric_unsupported';
  if (code === 1 || code === 2 || code === -1 || code === -2 || (status !== undefined && status >= 500)) return 'temporary';
  return 'unknown';
}

/** The header Meta sends with the usage of the Instagram business use case rate limit. */
export const BUSINESS_USAGE_HEADER = 'x-business-use-case-usage';

/**
 * The wait Meta announces before calls are accepted again, in ms: the largest
 * estimated_time_to_regain_access (minutes) of X-Business-Use-Case-Usage
 * ({"<id>": [{"type": "instagram", "estimated_time_to_regain_access": 12, …}]}).
 * undefined when the header is missing, malformed or announces no wait. Only
 * this number leaves the function: the header is never kept or logged.
 */
export function regainAccessMsOf(header: string | null | undefined): number | undefined {
  if (!header || header.length > 10_000) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(header);
  } catch {
    return undefined;
  }
  if (!isRecord(json)) return undefined;
  let minutes = 0;
  for (const usages of Object.values(json)) {
    if (!Array.isArray(usages)) continue;
    for (const usage of usages) {
      const value = isRecord(usage) ? finiteNumber(usage.estimated_time_to_regain_access) : null;
      if (value !== null && value > minutes) minutes = value;
    }
  }
  return minutes > 0 ? Math.round(Math.min(minutes, 24 * 60) * 60_000) : undefined;
}

/**
 * A platform message safe to keep on an error object: URLs and anything that
 * looks like a token or a secret are cut, and it is short. Never stored or
 * logged by the app; the live spike writes it to its report.
 */
export function sanitizePlatformMessage(message: unknown): string | null {
  if (typeof message !== 'string' || message.length === 0) return null;
  return message
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/(access_token|client_secret|token|code)=\S+/gi, '$1=[redacted]')
    .replace(/[A-Za-z0-9_\-.|%]{24,}/g, '[redacted]')
    .slice(0, 200);
}

/** A failed insights call: a category, Meta's numbers and (sanitized) message. */
export class InsightsReadError extends Error {
  readonly #platformMessage: string | null;

  constructor(
    readonly category: InsightsErrorCategory,
    readonly detail: PlatformErrorDetail,
    platformMessage: string | null = null,
  ) {
    super(`insights:${category}`);
    this.name = 'InsightsReadError';
    this.#platformMessage = sanitizePlatformMessage(platformMessage);
  }

  /** Sanitized platform message (not enumerable: never part of JSON.stringify). */
  get platformMessage(): string | null {
    return this.#platformMessage;
  }

  get userMessage(): string {
    return INSIGHTS_ERROR_MESSAGES[this.category];
  }
}

/**
 * What one real probe of a metric says about it: a number (or numbers by
 * breakdown) → confirmed; an error → unavailable (except when the probe could
 * not judge the metric: permission, token, rate limit, outage, no audience
 * yet, media gone).
 */
export function metricStatusFrom(
  outcome: { ok: true; value: number | null; breakdown?: Record<string, number> | string[] | null } | { ok: false; category: InsightsErrorCategory },
): MetricStatus {
  if (outcome.ok) {
    const hasBreakdown = Array.isArray(outcome.breakdown) ? outcome.breakdown.length > 0 : Boolean(outcome.breakdown && Object.keys(outcome.breakdown).length > 0);
    return outcome.value !== null || hasBreakdown ? 'confirmed' : 'unverified';
  }
  return outcome.category === 'metric_unsupported' || outcome.category === 'unknown' ? 'unavailable' : 'unverified';
}

// -----------------------------------------------------------------------------
// Permission rule (settings and, later, the analytics)
// -----------------------------------------------------------------------------

/** The account granted the insights permission (what the OAuth answered, stored in social_accounts.permissions). */
export function grantsInsights(permissions: readonly string[] | null | undefined): boolean {
  return Array.isArray(permissions) && permissions.includes(INSIGHTS_PERMISSION);
}
