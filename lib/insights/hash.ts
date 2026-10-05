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
