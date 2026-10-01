'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { signIn } from '@/app/(auth)/actions';
import { initialFormState } from '@/lib/auth/form-state';
import { Field, FormAlert } from './form-parts';

export function LoginForm({ next, notice, success }: { next: string; notice?: string; success?: string }) {
  const [state, action, pending] = useActionState(signIn, initialFormState);

  return (
    <form action={action} noValidate>
      {notice && !state.error && <div className="alert error">{notice}</div>}
      {success && !notice && !state.error && (
        <div className="alert success" role="status">
          {success}
        </div>
      )}
      <FormAlert state={state} />
      <input type="hidden" name="next" value={next} />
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
        label="Senha"
        type="password"
        autoComplete="current-password"
        required
        error={state.fieldErrors?.password}
      />
      <button className="btn primary block" disabled={pending}>
        {pending ? 'Entrando…' : 'Entrar'}
      </button>
      <div className="auth-links">
        <Link className="link" href="/forgot-password">
          Esqueci minha senha
        </Link>
        <span>
          Novo por aqui?{' '}
          <Link className="link" href="/signup">
            Criar conta
          </Link>
        </span>
      </div>
    </form>
  );
}
