// Fixtures shared by the Content Engine integration tests (not a test file:
// importing a test file would register its suites twice).

import type { WrittenDraft } from '@/lib/content/engine';
import { addDays } from '@/lib/content/plan';
import { localDate, type GeneratedStrategy } from '@/lib/strategy/engine';

export const TODAY = localDate(new Date());

export function activeStrategyInput(objective: string): GeneratedStrategy {
  return {
    plan: {
      objective,
      summary: 'Resumo.',
      pillars: [
        { name: 'Educação', description: '', percentage: 40, topics: ['Cuidados diários'], services: [] },
        { name: 'Bastidores', description: '', percentage: 35, topics: [], services: [] },
        { name: 'Conversão', description: '', percentage: 25, topics: [], services: [] },
      ],
      formats: { post: { share: 38, purpose: 'Feed' }, story: { share: 50, purpose: 'Stories' }, reel: { share: 12, purpose: 'Reels' } },
      frequency: { posts: 3, stories: 4, reels: 1 },
    },
    periodStart: TODAY,
    periodEnd: addDays(TODAY, 27),
    generation: {
      source: 'ai',
      task: 'marketing_strategy',
      provider: 'openai',
      model: 'gpt-6-sol',
      generatedAt: new Date().toISOString(),
      brandCompleteness: 60,
      warnings: [],
      editedAt: null,
    },
  };
}

let counter = 0;
export function writtenDraft(overrides: Partial<WrittenDraft> = {}): WrittenDraft {
  counter++;
  return {
    slot: counter,
    format: 'post',
    storyFormat: null,
    pillar: 'Educação',
    plannedDate: TODAY,
    topic: `Tema ${counter}`,
    objective: 'authority',
    serviceId: null,
    concept: 'Ideia do conteúdo.',
    title: `Título de teste ${counter}`,
    caption: 'Legenda.\n\nSegundo parágrafo.',
    script: null,
    cta: 'Comente',
    visualBrief: null,
    contentHash: `${'a'.repeat(28)}${String(counter).padStart(4, '0')}`,
    suggestedTopic: null,
    warnings: [],
    provider: 'openai',
    model: 'gpt-6-sol',
    ...overrides,
  };
}

export const batch = (drafts: WrittenDraft[]) => ({ drafts, generatedAt: new Date().toISOString(), batchId: crypto.randomUUID() });
