'use client';

import { startTransition, useCallback, type FormEvent } from 'react';

/**
 * onSubmit handler that dispatches a useActionState action by hand. React
 * resets uncontrolled fields after a `<form action>` submission; dispatching
 * manually keeps what the user typed when the server returns errors. The form
 * keeps `action={dispatch}` too, so it still works before hydration / without JS.
 */
export function useSubmitWithoutReset(dispatch: (formData: FormData) => void) {
  return useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const formData = new FormData(event.currentTarget);
      startTransition(() => dispatch(formData));
    },
    [dispatch],
  );
}
