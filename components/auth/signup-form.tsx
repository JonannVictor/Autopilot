'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { signUp } from '@/app/(auth)/actions';
import { initialFormState } from '@/lib/auth/form-state';
import { PASSWORD_MIN_LENGTH } from '@/lib/auth/validation';
import { Field, FormAlert } from './form-parts';

export function SignUpForm() {
  const [state, action, pending] = useActionState(signUp, initialFormState);

  if (state.message) {
    return (
      <>
        <FormAlert state={state} />
        <div className="auth-links">
          <Link className="link" href="/login">
            Voltar para o login
          </Link>
        </div>
      </>
    );
  }

  return (
    <form action={action} noValidate>
      <FormAlert state={state} />
      <Field
        name="name"
        label="Seu nome"
        autoComplete="name"
        required
        maxLength={120}
        defaultValue={state.values?.name}
        error={state.fieldErrors?.name}
      />
      <Field
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        required
        defaultValue={state.values?.email}
        error={state.fieldErrors?.email}
      />
      <Field
        name="password"
        label={`Senha (mínimo ${PASSWORD_MIN_LENGTH} caracteres)`}
        type="password"
        autoComplete="new-password"
        required
        minLength={PASSWORD_MIN_LENGTH}
        error={state.fieldErrors?.password}
      />
      <button className="btn primary block" disabled={pending}>
        {pending ? 'Criando conta…' : 'Criar conta'}
      </button>
      <div className="auth-links">
        <span>
          Já tem conta?{' '}
          <Link className="link" href="/login">
            Entrar
          </Link>
        </span>
      </div>
    </form>
  );
}
