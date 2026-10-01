// Maps Supabase Auth errors to messages safe to show to the user. Unknown
// errors get a generic message; details stay in the server logs.

type AuthErrorLike = { code?: string | null; status?: number | null; message?: string } | null | undefined;

export const ACCOUNT_EXISTS_MESSAGE =
  'Já existe uma conta com esse email. Entre com sua senha ou use “Esqueci minha senha” na tela de login.';

const MESSAGES: Record<string, string> = {
  invalid_credentials: 'Email ou senha incorretos.',
  email_not_confirmed: 'Confirme seu email antes de entrar. Verifique sua caixa de entrada.',
  user_already_exists: ACCOUNT_EXISTS_MESSAGE,
  email_exists: ACCOUNT_EXISTS_MESSAGE,
  weak_password: 'Senha fraca. Use uma senha mais longa e difícil de adivinhar.',
  same_password: 'A nova senha precisa ser diferente da atual.',
  over_email_send_rate_limit: 'Muitos emails enviados em pouco tempo. Aguarde alguns minutos e tente de novo.',
  over_request_rate_limit: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.',
  email_address_invalid: 'Informe um email válido.',
  email_address_not_authorized:'O envio de email para esse endereço ainda não está liberado. Fale com o suporte.',
  signup_disabled: 'Novos cadastros estão temporariamente desativados.',
  session_not_found: 'Sua sessão expirou. Entre novamente.',
  reauthentication_needed: 'Por segurança, entre novamente antes de trocar a senha.',
};

export const GENERIC_AUTH_ERROR = 'Não foi possível concluir agora. Tente novamente em instantes.';

export function authErrorMessage(error: AuthErrorLike): string {
  if (!error) return GENERIC_AUTH_ERROR;
  if (error.code && MESSAGES[error.code]) return MESSAGES[error.code];
  if (error.status === 429) return MESSAGES.over_request_rate_limit;
  return GENERIC_AUTH_ERROR;
}

/** Error codes carried in `/login?error=` by the callback routes. */
export const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  link_invalid: 'O link é inválido ou expirou. Solicite um novo.',
  session_expired: 'Sua sessão expirou. Entre novamente.',
};

/** Success notices carried in `/login?notice=`. */
export const LOGIN_NOTICE_MESSAGES: Record<string, string> = {
  account_deleted: 'Sua conta foi excluída. Obrigado por usar o Autopilot.',
};
