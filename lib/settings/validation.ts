// Server-side validation of the /settings form. The inputs' min/max in the
// browser are UX only; these checks are the ones that count.

import { z } from 'zod';
import { readString, type FieldErrors } from '@/lib/auth/validation';
import { FREQUENCY_KEYS, FREQUENCY_LABELS, FREQUENCY_LIMITS, FREQUENCY_MIN_TOTAL, weeklyTotal, type PostingFrequency } from './frequency';

export type SettingsField = keyof PostingFrequency | 'total';

type Parsed = { ok: true; data: PostingFrequency } | { ok: false; fieldErrors: FieldErrors<SettingsField> };

function countSchema(key: keyof PostingFrequency) {
  const max = FREQUENCY_LIMITS[key];
  const message = `${FREQUENCY_LABELS[key]}: informe um número inteiro de 0 a ${max}.`;
  return z
    .string()
    .trim()
    .regex(/^\d{1,3}$/, message)
    .transform(Number)
    .pipe(z.number().int().min(0, message).max(max, message));
}

export function parseSettingsForm(formData: FormData): Parsed {
  const fieldErrors: FieldErrors<SettingsField> = {};
  const frequency = {} as PostingFrequency;

  for (const key of FREQUENCY_KEYS) {
    const parsed = countSchema(key).safeParse(readString(formData, key));
    if (parsed.success) frequency[key] = parsed.data;
    else fieldErrors[key] = parsed.error.issues[0]?.message;
  }
  if (Object.keys(fieldErrors).length === 0 && weeklyTotal(frequency) < FREQUENCY_MIN_TOTAL) {
    fieldErrors.total = 'Planeje pelo menos 1 conteúdo por semana.';
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, data: frequency };
}
