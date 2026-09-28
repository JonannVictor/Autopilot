'use client';

import { useActionState } from 'react';
import { createFirstOrganization } from '@/app/onboarding/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { initialFormState } from '@/lib/auth/form-state';

export function OrganizationForm() {
  const [state, action, pending] = useActionState(createFirstOrganization, initialFormState);
  const v = state.values ?? {};
  const e = state.fieldErrors ?? {};

  return (
    <form action={action} className="card form" noValidate>
      <FormAlert state={state} />
      <Field name="name" label="Nome da empresa" required maxLength={120} defaultValue={v.name} error={e.name} />
      <Field
        name="segment"
        label="Segmento"
        placeholder="Ex.: agência digital, clínica, restaurante"
        required
        maxLength={120}
        defaultValue={v.segment}
        error={e.segment}
      />
      <Field name="city" label="Cidade" required maxLength={120} defaultValue={v.city} error={e.city} />
      <Field
        name="description"
        label="Descrição"
        multiline
        placeholder="O que a empresa faz e para quem."
        required
        maxLength={1000}
        defaultValue={v.description}
        error={e.description}
      />
      <button className="btn primary" disabled={pending}>
        {pending ? 'Criando organização…' : 'Criar organização'}
      </button>
    </form>
  );
}
