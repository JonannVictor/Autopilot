'use client';

import { useActionState, useState } from 'react';
import { saveSettingsAction } from '@/app/(app)/settings/actions';
import { FormAlert } from '@/components/auth/form-parts';
import { useSubmitWithoutReset } from '@/components/brand/use-submit';
import { initialFormState, type FormState } from '@/lib/auth/form-state';
import {
  FREQUENCY_KEYS,
  FREQUENCY_LABELS,
  FREQUENCY_LIMITS,
  type PostingFrequency,
} from '@/lib/settings/frequency';
import type { SettingsField } from '@/lib/settings/validation';

export const SETTINGS_FORM_ID = 'settings-form';

const HINTS: Record<keyof PostingFrequency, string> = {
  posts: 'Posts e carrosséis no feed.',
  stories: 'Stories de relacionamento e bastidores.',
  reels: 'Vídeos curtos para alcance.',
};

type Props = { frequency: PostingFrequency; cycleWeeks: number; updatedAt: string | null };

export function FrequencyForm(props: Props) {
  const [state, dispatch, pending] = useActionState<FormState<SettingsField>, FormData>(saveSettingsAction, initialFormState);
  // A saved version remounts the fields with the saved values.
  return <Fields key={props.updatedAt ?? 'defaults'} {...props} state={state} dispatch={dispatch} pending={pending} />;
}

function Fields({
  frequency,
  cycleWeeks,
  state,
  dispatch,
  pending,
}: Props & { state: FormState<SettingsField>; dispatch: (formData: FormData) => void; pending: boolean }) {
  const onSubmit = useSubmitWithoutReset(dispatch);
  const [values, setValues] = useState<Record<keyof PostingFrequency, string>>({
    posts: String(frequency.posts),
    stories: String(frequency.stories),
    reels: String(frequency.reels),
  });
  const errors = state.fieldErrors ?? {};
  const total = FREQUENCY_KEYS.reduce((sum, key) => sum + (Number(values[key]) || 0), 0);
  const dirty = FREQUENCY_KEYS.some((key) => values[key] !== String(frequency[key]));

  return (
    <form id={SETTINGS_FORM_ID} action={dispatch} onSubmit={onSubmit} className="settings-form" noValidate aria-busy={pending}>
      <div className="frequency-grid">
        {FREQUENCY_KEYS.map((key) => (
          <div className="field" key={key}>
            <label htmlFor={`settings-${key}`}>{FREQUENCY_LABELS[key]} por semana</label>
            <input
              id={`settings-${key}`}
              name={key}
              type="number"
              inputMode="numeric"
              min={0}
              max={FREQUENCY_LIMITS[key]}
              step={1}
              required
              value={values[key]}
              onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
              aria-invalid={Boolean(errors[key])}
              aria-describedby={errors[key] ? `settings-${key}-error` : `settings-${key}-hint`}
              disabled={pending}
            />
            {errors[key] ? (
              <span id={`settings-${key}-error`} className="field-error">
                {errors[key]}
              </span>
            ) : (
              <span id={`settings-${key}-hint`} className="hint">
                {HINTS[key]} Máximo {FREQUENCY_LIMITS[key]}.
              </span>
            )}
          </div>
        ))}
      </div>

      <p className="hint" aria-live="polite">
        Total: <strong>{total}</strong> conteúdos por semana · <strong>{total * cycleWeeks}</strong> por ciclo de {cycleWeeks} semanas.
      </p>

      <div className="save-bar">
        <div className="save-status" aria-live="polite">
          <FormAlert state={state} />
          {!state.error && !state.message && dirty && <span className="hint unsaved">Alterações não salvas.</span>}
        </div>
        <div className="save-actions">
          <button type="submit" className="btn primary" disabled={pending}>
            {pending ? 'Salvando…' : 'Salvar configurações'}
          </button>
        </div>
      </div>
    </form>
  );
}
