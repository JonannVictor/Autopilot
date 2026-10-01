'use client';

import { Trash2 } from 'lucide-react';
import { useActionState, useRef } from 'react';
import { deleteAccountAction } from '@/app/(app)/settings/actions';
import { Field, FormAlert } from '@/components/auth/form-parts';
import { initialFormState, type FormState } from '@/lib/auth/form-state';

/**
 * "Excluir conta" button + confirmation dialog holding the real form (password
 * required). `ownedOrganizations` are the organizations the user solely owns:
 * they are deleted with the account, so the dialog names them.
 */
export function DeleteAccount({ ownedOrganizations }: { ownedOrganizations: string[] }) {
  const [state, dispatch, pending] = useActionState<FormState<'password'>, FormData>(deleteAccountAction, initialFormState);
  const dialog = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button type="button" className="btn danger small" onClick={() => dialog.current?.showModal()}>
        <Trash2 size={14} aria-hidden /> Excluir conta
      </button>
      <dialog ref={dialog} className="confirm-dialog" aria-labelledby="account-delete-title">
        <form id="account-delete" action={dispatch} className="confirm-form" noValidate>
          <h2 id="account-delete-title">Excluir sua conta?</h2>
          <ul className="plain-list confirm-notes">
            <li>
              <strong>Esta ação é permanente e não pode ser desfeita.</strong> Seu login deixa de existir e você sai de todas as
              organizações.
            </li>
            {ownedOrganizations.length > 0 && (
              <li>
                {ownedOrganizations.length === 1 ? 'A organização ' : 'As organizações '}
                <strong>{ownedOrganizations.join(', ')}</strong>
                {ownedOrganizations.length === 1 ? ', da qual você é o único proprietário, será excluída' : ', das quais você é o único proprietário, serão excluídas'}{' '}
                com todo o conteúdo: Brand Brain, serviços, estratégias, conteúdos e histórico.
              </li>
            )}
          </ul>
          <Field
            name="password"
            idPrefix="account-delete"
            label="Digite sua senha para confirmar"
            type="password"
            autoComplete="current-password"
            required
            error={state.fieldErrors?.password}
          />
          <div aria-live="polite">
            <FormAlert state={state} />
          </div>
          <div className="confirm-actions">
            <button type="button" className="btn ghost" onClick={() => dialog.current?.close()} disabled={pending}>
              Cancelar
            </button>
            <button type="submit" className="btn danger-solid" disabled={pending}>
              {pending ? 'Excluindo…' : 'Excluir conta permanentemente'}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
