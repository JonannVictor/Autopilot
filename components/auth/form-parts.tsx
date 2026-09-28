import type { FormState } from '@/lib/auth/form-state';

type FieldProps = {
  name: string;
  label: string;
  error?: string;
  multiline?: boolean;
  /** Prefix of the element ids, for pages with two forms sharing field names. */
  idPrefix?: string;
} & React.InputHTMLAttributes<HTMLInputElement>;

export function Field({ name, label, error, multiline, idPrefix = 'field', ...inputProps }: FieldProps) {
  const id = `${idPrefix}-${name}`;
  const describedBy = error ? `${id}-error` : undefined;

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {multiline ? (
        <textarea
          id={id}
          name={name}
          required={inputProps.required}
          maxLength={inputProps.maxLength}
          defaultValue={inputProps.defaultValue}
          placeholder={inputProps.placeholder}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
        />
      ) : (
        <input id={id} name={name} aria-invalid={Boolean(error)} aria-describedby={describedBy} {...inputProps} />
      )}
      {error && (
        <span id={describedBy} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

export function FormAlert({ state }: { state: FormState }) {
  if (state.error) {
    return (
      <div className="alert error" role="alert">
        {state.error}
      </div>
    );
  }
  if (state.message) {
    return (
      <div className="alert success" role="status">
        {state.message}
      </div>
    );
  }
  return null;
}
