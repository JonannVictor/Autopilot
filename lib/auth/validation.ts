// Server-side validation for auth forms. The browser's `required`/`type=email`
// attributes are convenience only; these checks are the ones that count.

export const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 72; // bcrypt ignores anything beyond 72 bytes
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type FieldErrors<T extends string> = Partial<Record<T, string>>;

export function readString(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === 'string' ? value : '';
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function validateEmail(email: string): string | undefined {
  if (!email) return 'Informe seu email.';
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return 'Informe um email válido.';
  return undefined;
}

export function validateNewPassword(password: string, confirmation?: string): string | undefined {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `A senha precisa ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`;
  }
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_LENGTH) {
    return 'A senha é longa demais.';
  }
  if (confirmation !== undefined && confirmation !== password) return 'As senhas não conferem.';
  return undefined;
}

export function validateSignUp(input: { name: string; email: string; password: string }) {
  const errors: FieldErrors<'name' | 'email' | 'password'> = {};
  const name = input.name.trim();
  if (!name) errors.name = 'Informe seu nome.';
  else if (name.length > 120) errors.name = 'Nome longo demais.';
  errors.email = validateEmail(input.email);
  errors.password = validateNewPassword(input.password);
  return compact(errors);
}

export function compact<T extends string>(errors: FieldErrors<T>): FieldErrors<T> {
  return Object.fromEntries(Object.entries(errors).filter(([, v]) => v)) as FieldErrors<T>;
}
