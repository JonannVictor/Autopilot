'use client';

// In-app confirmation modal, replacing window.confirm: same gate before a
// destructive or discarding action, but rendered in the DOM (a native
// dialog element with real buttons), so it is styled like the rest of the
// app and browser automation can see and click it — window.confirm is
// auto-dismissed by automation, which silently cancelled the action.

import { useId } from 'react';

export type ConfirmDialogProps = {
  open: boolean;
  /** Question shown as the dialog title (e.g. "Excluir este rascunho?"). */
  title: string;
  /** Optional consequence text under the title. */
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  tone = 'primary',
  pending = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  if (!open) return null;
  return (
    <dialog
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      className="confirm-dialog"
      aria-labelledby={titleId}
      onClose={onCancel}
      onClick={(event) => {
        // Click on the backdrop (the dialog element itself) cancels.
        if (event.target === event.currentTarget && !pending) onCancel();
      }}
    >
      <div className="confirm-form">
        <h2 id={titleId}>{title}</h2>
        {message && <p className="confirm-notes">{message}</p>}
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={onCancel} disabled={pending}>
            {cancelLabel}
          </button>
          <button type="button" className={`btn ${tone}`} onClick={onConfirm} disabled={pending} autoFocus>
            {pending ? 'Enviando…' : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
