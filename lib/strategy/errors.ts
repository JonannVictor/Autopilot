// Strategy generation errors shown to the user. Provider details, stack traces
// and model output never reach these messages.

import { AIError, classifyAIFailure } from '@/lib/ai/errors';
import { StrategyError } from './validate';

export type StrategyGenerationErrorCode = 'incomplete_brand' | 'not_configured' | 'busy' | 'ai_failed' | 'unexpected';

export const STRATEGY_ERROR_MESSAGES: Record<StrategyGenerationErrorCode, string> = {
  incomplete_brand: 'Complete o Brand Brain antes de gerar a estratégia: falta dizer o que a empresa faz e para quem.',
  not_configured: 'A geração por IA ainda não está disponível neste ambiente.',
  busy: 'Muitas gerações seguidas. Aguarde alguns minutos e tente novamente.',
  ai_failed: 'A IA não conseguiu montar a estratégia desta vez. Tente novamente em instantes.',
  unexpected: 'Ocorreu um erro inesperado ao gerar a estratégia.',
};

export function strategyErrorCode(error: unknown): StrategyGenerationErrorCode {
  // After a fallback, the message reflects what happened to every provider.
  if (error instanceof AIError) return classifyAIFailure(error);
  if (error instanceof StrategyError) return 'ai_failed';
  return 'unexpected';
}
