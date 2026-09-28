// State returned by Server Actions to forms driven by useActionState.

export type FormState<Field extends string = string> = {
  /** Error for the whole form. */
  error?: string;
  /** Success/info message (e.g. "check your inbox"). */
  message?: string;
  fieldErrors?: Partial<Record<Field, string>>;
  /** Submitted values to refill the form after an error (never passwords). */
  values?: Partial<Record<Field, string>>;
};

export const initialFormState: FormState = {};
