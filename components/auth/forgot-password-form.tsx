'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { requestPasswordReset } from '@/app/(auth)/actions';
import { initialFormState } from '@/lib/auth/form-state';
import { Field, FormAlert } from './form-parts';

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(requestPasswordReset, initialFormState);

  return (
    <form action={action} noValidate>
      <FormAlert state={state} />
      {!state.message && (
        <>
          <Field
            name="email"
            label="Email da sua conta"
            type="email"
            autoComplete="email"
            required
            defaultValue={state.values?.email}
            error={state.fieldErrors?.email}
          />
          <button className="btn primary block" disabled={pending}>
            {pending ? 'Enviando…' : 'Enviar link de recuperação'}
          </button>
        </>
      )}
      <div className="auth-links">
        <Link className="link" href="/login">
          Voltar para o login
        </Link>
      </div>
    </form>
  );
}
