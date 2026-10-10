// The fingerprint of a snapshot's values: SHA-256 (hex) of their canonical
// JSON (keys sorted; null stays null, so "not returned" and 0 differ).

import { createHash } from 'node:crypto';
import type { MetricValues } from './types';

export function canonicalValues(values: MetricValues): string {
  const sorted = Object.keys(values)
    .sort()
    .map((key) => [key, values[key] ?? null] as const);
  return JSON.stringify(Object.fromEntries(sorted));
}

export function valuesHash(values: MetricValues): string {
  return createHash('sha256').update(canonicalValues(values)).digest('hex');
}

/** Canonical JSON of any value: object keys sorted at every level; undefined → null. */
export function canonicalJson(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (item === undefined || item === null) return null;
    if (Array.isArray(item)) return item.map(normalize);
    if (typeof item === 'object') {
      const record = item as Record<string, unknown>;
      return Object.fromEntries(Object.keys(record).sort().map((key) => [key, normalize(record[key])]));
    }
    return item;
  };
  return JSON.stringify(normalize(value));
}

/** SHA-256 (hex) of canonicalJson(value). */
export function hashOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
