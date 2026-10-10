// Publishing Engine errors and the messages shown to the user. A platform's
// raw answer, tokens, secrets and URLs never reach these messages: a failure
// keeps only a short code (publications.last_error_code) and our own text. The
// platform's error numbers go to the server log only (to talk to support).
// No server imports: the UI reads the labels too.

export type PublishingErrorCode =
  | 'not_configured'
  | 'forbidden'
  | 'not_found'
  | 'account_disconnected'
  | 'account_mismatch'
  | 'token_expired'
  | 'missing_permission'
  | 'account_not_eligible'
  | 'account_restricted'
  | 'unsupported_format'
  | 'invalid_creative'
  | 'invalid_caption'
  | 'content_not_approved'
  | 'creative_not_approved'
  | 'creative_outdated'
  | 'already_published'
  | 'in_progress'
  | 'content_changed'
  | 'rate_limited'
  | 'media_unreachable'
  | 'meta_error'
  | 'timeout'
  | 'oauth_denied'
  | 'oauth_state_invalid'
  | 'oauth_failed'
  | 'schedule_missed'
  | 'content_reopened'
  | 'unexpected';

export const PUBLISHING_ERROR_MESSAGES: Record<PublishingErrorCode, string> = {
  not_configured: 'A integração com o Instagram ainda não está configurada neste ambiente.',
  forbidden: 'Somente proprietários e administradores podem conectar contas e publicar.',
  not_found: 'Conteúdo não encontrado nesta organização. Recarregue a página.',
  account_disconnected: 'Conta desconectada. Conecte o Instagram em Configurações.',
  account_mismatch:
    'Esta organização já está ligada a outra conta do Instagram. Entre no Instagram com a mesma conta para reconectar; a troca de conta ainda não está disponível.',
  token_expired: 'O acesso ao Instagram expirou ou foi revogado. Reconecte a conta em Configurações.',
  missing_permission: 'Permissão insuficiente: reconecte o Instagram e autorize a publicação de conteúdo.',
  account_not_eligible: 'Conta não elegível: a publicação exige uma conta profissional do Instagram (empresa ou criador de conteúdo).',
  account_restricted: 'O Instagram restringiu esta conta. Resolva a pendência no app do Instagram e tente de novo.',
  unsupported_format: 'Formato não suportado: nesta etapa publicamos post (imagem única) e story (imagem única).',
  invalid_creative: 'Criativo inválido para o Instagram (formato, tamanho ou proporção da imagem).',
  invalid_caption: 'A legenda passa dos limites do Instagram (2.200 caracteres, 30 hashtags, 20 menções).',
  content_not_approved: 'O conteúdo precisa estar aprovado.',
  creative_not_approved: 'O criativo atual precisa estar aprovado.',
  creative_outdated: 'O texto da arte não corresponde mais ao conteúdo: recomponha e aprove o criativo de novo.',
  already_published: 'Publicação já realizada: este conteúdo já foi publicado nesta plataforma.',
  in_progress: 'Este conteúdo já está sendo publicado. Aguarde o resultado.',
  content_changed: 'O conteúdo ou o criativo mudou durante a publicação; nada foi publicado. Revise e tente de novo.',
  rate_limited: 'O Instagram atingiu o limite de publicações por API desta conta nas últimas 24 horas. Tente mais tarde.',
  media_unreachable: 'O Instagram não conseguiu baixar a imagem. Tente novamente.',
  meta_error: 'Erro da Meta: o Instagram não concluiu a publicação. Tente novamente em instantes.',
  timeout: 'Tempo limite: o Instagram demorou demais para responder. Tente novamente.',
  oauth_denied: 'A conexão foi cancelada no Instagram.',
  oauth_state_invalid: 'A conexão expirou ou não começou nesta sessão. Comece de novo em Configurações.',
  oauth_failed: 'Não foi possível concluir a conexão com o Instagram. Tente novamente.',
  schedule_missed: 'O horário agendado passou há mais de 6 horas sem que a publicação saísse. Nada foi publicado: reagende ou publique agora.',
  content_reopened: 'O conteúdo foi reaberto para revisão e o agendamento foi cancelado.',
  unexpected: 'Ocorreu um erro inesperado na publicação.',
};

export function isPublishingErrorCode(value: string | null | undefined): value is PublishingErrorCode {
  return typeof value === 'string' && Object.hasOwn(PUBLISHING_ERROR_MESSAGES, value);
}

/** Message for a stored error code (unknown codes get the generic one). */
export function publishingErrorMessage(code: string | null | undefined): string {
  return isPublishingErrorCode(code) ? PUBLISHING_ERROR_MESSAGES[code] : PUBLISHING_ERROR_MESSAGES.unexpected;
}

/** What a platform said about a failure, for the server log only (never shown, never stored). */
export type PlatformErrorDetail = {
  status?: number;
  code?: number;
  subcode?: number;
  type?: string;
  traceId?: string;
  /** A label read from the platform's message when one code means several things (never the text itself). */
  hint?: 'not_enough_viewers' | 'object_missing' | 'invalid_metric';
  /**
   * How long until the platform accepts calls again, in ms (Meta's
   * estimated_time_to_regain_access of X-Business-Use-Case-Usage). Only the
   * number is kept, never the header. Publishing ignores it.
   */
  retryAfterMs?: number;
};

export class PublishingError extends Error {
  constructor(
    readonly code: PublishingErrorCode,
    readonly options: {
      retryable?: boolean;
      detail?: PlatformErrorDetail;
      /**
       * The final publish call may have gone through and the platform could not
       * be asked: the attempt must NOT be marked failed (a retry with a new
       * container could publish twice). It stays "publishing" until its lock
       * goes stale; the next attempt checks the saved container first.
       */
      uncertain?: boolean;
    } = {},
  ) {
    super(`publishing:${code}`);
    this.name = 'PublishingError';
  }

  get retryable(): boolean {
    return this.options.retryable ?? false;
  }

  get uncertain(): boolean {
    return this.options.uncertain ?? false;
  }

  get detail(): PlatformErrorDetail | undefined {
    return this.options.detail;
  }
}

/** Codes that need the account to be reconnected (the stored token is no longer useful). */
export const REAUTH_CODES: readonly PublishingErrorCode[] = ['token_expired', 'missing_permission', 'account_not_eligible'];

/**
 * A short description of an unexpected error for the server log: the message
 * and code of an Error or of a database error (Postgres messages name the
 * constraint, never the row; the row goes to "details", which is left out).
 * Never a token: those only live in SecretToken.
 */
export function errorSummary(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200);
  if (typeof error === 'object' && error !== null) {
    const { message, code } = error as { message?: unknown; code?: unknown };
    const text = [typeof code === 'string' ? code : null, typeof message === 'string' ? message : null].filter(Boolean).join(' ');
    if (text) return text.slice(0, 200);
  }
  return 'unknown';
}

/** Any failure collapsed into a stored code. */
export function publishingErrorCode(error: unknown): PublishingErrorCode {
  if (error instanceof PublishingError) return error.code;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'timeout';
  return 'unexpected';
}
