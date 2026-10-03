'use client';

// "Fuso horário" on /settings: the organization's IANA time zone. Scheduled
// publications are typed and shown in it (the database stores instants, so a
// change only changes how existing schedules are shown, never when they go out).

import { useActionState } from 'react';
import { saveTimeZoneAction } from '@/app/(app)/settings/actions';
import { FormAlert } from '@/components/auth/form-parts';
import { initialFormState, type FormState } from '@/lib/auth/form-state';

type Props = { timeZone: string; options: { value: string; label: string }[] };

export function TimeZoneForm({ timeZone, options }: Props) {
  const [state, dispatch, pending] = useActionState<FormState<'timezone'>, FormData>(saveTimeZoneAction, initialFormState);
  return (
    <form id="timezone-form" action={dispatch} className="timezone-form">
      <div className="field">
        <label htmlFor="timezone">Fuso horário da organização</label>
        <select id="timezone" name="timezone" defaultValue={timeZone} aria-invalid={Boolean(state.fieldErrors?.timezone)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {state.fieldErrors?.timezone && <span className="field-error">{state.fieldErrors.timezone}</span>}
      </div>
      <button type="submit" className="btn small primary" disabled={pending}>
        {pending ? 'Salvando…' : 'Salvar fuso horário'}
      </button>
      <FormAlert state={state} />
    </form>
  );
}
