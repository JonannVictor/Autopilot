// Content generation errors shown to the user. Provider details, stack traces
// and model output never reach these messages.

import { AIError, classifyAIFailure } from '@/lib/ai/errors';
import { ContentError } from './validate';

export type ContentGenerationErrorCode =
  | 'no_strategy'
  | 'incomplete_brand'
  | 'cycle_complete'
  | 'not_regenerable'
  | 'not_configured'
  | 'busy'
  | 'ai_failed'
  | 'unexpected';

export const CONTENT_ERROR_MESSAGES: Record<ContentGenerationErrorCode, string> = {
  no_strategy: 'Ative uma estratégia antes de gerar conteúdos: a Content Engine segue os pilares da estratégia ativa.',
  incomplete_brand: 'Complete o Brand Brain antes de gerar conteúdos: falta dizer o que a empresa faz e para quem.',
  cycle_complete:
    'O ciclo da estratégia ativa já está todo planejado (ou terminou). Gere e ative uma nova estratégia para planejar as próximas semanas.',
  not_regenerable: 'Só rascunhos da estratégia ativa podem ser regenerados. Recarregue a página.',
  not_configured: 'A geração por IA ainda não está disponível neste ambiente.',
  busy: 'Muitas gerações seguidas. Aguarde alguns minutos e tente novamente.',
  ai_failed: 'A IA não conseguiu escrever conteúdos válidos desta vez. Tente novamente em instantes.',
  unexpected: 'Ocorreu um erro inesperado ao gerar os conteúdos.',
};

export function contentErrorCode(error: unknown): ContentGenerationErrorCode {
  // After a fallback, the message reflects what happened to every provider.
  if (error instanceof AIError) return classifyAIFailure(error);
  if (error instanceof ContentError) return 'ai_failed';
  return 'unexpected';
}
