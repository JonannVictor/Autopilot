// Creative Engine errors and messages shown to the user. Provider details,
// stack traces and model output never reach these messages; a version that
// failed keeps only the short code (content_creatives.error_code). No server
// imports: the /content UI reads the labels too.

import { AIError, classifyAIFailure } from '@/lib/ai/errors';

export type CreativeErrorCode =
  | 'not_configured'
  | 'busy'
  | 'already_generating'
  | 'unsupported_format'
  | 'not_found'
  | 'not_recomposable'
  | 'refused'
  | 'brief_failed'
  | 'image_failed'
  | 'compose_failed'
  | 'storage_failed'
  | 'timeout'
  | 'unexpected';

export class CreativeError extends Error {
  constructor(readonly code: CreativeErrorCode) {
    super(`creative:${code}`);
    this.name = 'CreativeError';
  }
}

export const CREATIVE_ERROR_MESSAGES: Record<CreativeErrorCode, string> = {
  not_configured: 'A geração de imagens ainda não está disponível neste ambiente.',
  busy: 'Muitas gerações de criativo seguidas. Aguarde alguns minutos e tente novamente.',
  already_generating: 'Já existe um criativo sendo gerado para este conteúdo. Aguarde ele terminar.',
  unsupported_format: 'Este formato ainda não tem criativo automático.',
  not_found: 'Conteúdo não encontrado nesta organização. Recarregue a página.',
  not_recomposable: 'Esta versão não pode ser recomposta (a imagem-base não está disponível).',
  refused: 'O gerador de imagens recusou este pedido pelas regras de segurança dele. Ajuste a direção visual do conteúdo e tente de novo.',
  brief_failed: 'A IA não conseguiu montar o briefing visual desta vez. Tente novamente em instantes.',
  image_failed: 'O gerador de imagens não respondeu como esperado. Tente novamente em instantes.',
  compose_failed: 'A imagem foi gerada, mas não conseguimos aplicar o texto e a logo. Tente novamente.',
  storage_failed: 'A imagem foi gerada, mas não conseguimos salvá-la. Tente novamente.',
  timeout: 'A geração demorou demais e foi interrompida. Tente novamente.',
  unexpected: 'Ocorreu um erro inesperado ao gerar o criativo.',
};

/** Message for a stored error code (unknown codes get the generic one). */
export function creativeErrorMessage(code: string | null): string {
  return (code && CREATIVE_ERROR_MESSAGES[code as CreativeErrorCode]) || CREATIVE_ERROR_MESSAGES.unexpected;
}

/** Collapses a failure of the pipeline into a stored code. `stage` says which step failed. */
export function creativeErrorCode(error: unknown, stage: 'brief' | 'image' | 'compose' | 'storage'): CreativeErrorCode {
  if (error instanceof CreativeError) return error.code;
  if (error instanceof AIError) {
    if (error.code === 'refused') return 'refused';
    if (error.code === 'timeout') return 'timeout';
    const kind = classifyAIFailure(error);
    if (kind === 'not_configured') return 'not_configured';
    if (kind === 'busy') return 'busy';
    return stage === 'brief' ? 'brief_failed' : 'image_failed';
  }
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'timeout';
  return stage === 'compose' ? 'compose_failed' : stage === 'storage' ? 'storage_failed' : 'unexpected';
}

/** Neutral fallbacks recorded with a version (content_creatives.fallbacks), in the user's words. */
export const FALLBACK_LABELS: Record<string, string> = {
  brand_colors_missing: 'Sem cores no Brand Brain: usada uma paleta neutra.',
  logo_missing: 'Sem logo no Brand Brain: criativo sem logo.',
  logo_unavailable: 'Não foi possível carregar a logo do Brand Brain: criativo sem logo.',
  logo_unsupported: 'A logo do Brand Brain não está em PNG, JPG ou WebP: criativo sem logo.',
  headline_too_long: 'Título longo demais para a arte: imagem sem texto sobreposto.',
  headline_split: 'O título estava longo para a arte: a primeira frase virou o título e o restante, o texto de apoio.',
  headline_claim_removed: 'O título tem uma afirmação que o Brand Brain não confirma: não foi aplicado na arte.',
  cta_claim_removed: 'O CTA tem uma afirmação que o Brand Brain não confirma: não foi aplicado na arte.',
  cta_too_long: 'CTA longo demais para a arte: aplicado só o título.',
  headline_emoji_removed: 'Emojis do título não são desenhados na arte.',
  cta_emoji_removed: 'Emojis do CTA não são desenhados na arte.',
  body_too_long: 'Texto de apoio de uma tela do story longo demais para a arte: tela só com o título.',
  body_truncated: 'O texto de apoio estava longo para a arte: foram aplicadas as frases que cabem na tela.',
  body_claim_removed: 'O texto de apoio de uma tela do story tem uma afirmação que o Brand Brain não confirma: não foi aplicado na arte.',
  body_emoji_removed: 'Emojis do texto de apoio do story não são desenhados na arte.',
  frame_image_reused: 'A imagem de uma tela do story não foi gerada: essa tela reutiliza a imagem de outra tela da sequência.',
};

export function fallbackLabel(code: string): string {
  return FALLBACK_LABELS[code] ?? code;
}
