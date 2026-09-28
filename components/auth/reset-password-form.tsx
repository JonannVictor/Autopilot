'use client';

import { useActionState } from 'react';
import { updatePassword } from '@/app/(auth)/actions';
import { initialFormState } from '@/lib/auth/form-state';
import { PASSWORD_MIN_LENGTH } from '@/lib/auth/validation';
import { Field, FormAlert } from './form-parts';

export function ResetPasswordForm() {
  const [state, action, pending] = useActionState(updatePassword, initialFormState);

  return (
    <form action={action} noValidate>
      <FormAlert state={state} />
      <Field
        name="password"
        label={`Nova senha (mínimo ${PASSWORD_MIN_LENGTH} caracteres)`}
        type="password"
        autoComplete="new-password"
        required
        minLength={PASSWORD_MIN_LENGTH}
        error={state.fieldErrors?.password}
      />
      <Field name="confirmation" label="Confirme a nova senha" type="password" autoComplete="new-password" required />
      <button className="btn primary block" disabled={pending}>
        {pending ? 'Salvando…' : 'Salvar nova senha'}
      </button>
    </form>
  );
}
