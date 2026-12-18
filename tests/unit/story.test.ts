import { describe, expect, it } from 'vitest';
import {
  formatStoryScreens,
  isInformativeSingle,
  parseStoryScreens,
  singleStoryProblem,
  storyFormatAt,
  storyFormatOfScript,
  storyFormatProblem,
  storyScreenProblem,
} from '@/lib/content/story';

const VALID = [
  'Antes de desenvolver um sistema, uma pergunta muda tudo:',
  'Ele é pra tua operação interna ou pros teus clientes usarem?\nA resposta define as telas e até o custo.',
  'Tu já parou pra pensar nisso? Responde aqui ou chama no Direct.',
];

describe('story sequence format', () => {
  it('parses 3 screens separated by --- and formats them back', () => {
    const script = formatStoryScreens(VALID);
    expect(parseStoryScreens(script)).toEqual(VALID);
    expect(storyScreenProblem(VALID)).toBeNull();
  });

  it('strips "Tela N:" labels the model adds', () => {
    const script = 'Tela 1: Contexto aqui.\n---\nTela 2: Informação útil.\n---\nTela 3: E aí, responde ao story?';
    expect(parseStoryScreens(script)).toEqual(['Contexto aqui.', 'Informação útil.', 'E aí, responde ao story?']);
  });

  it('a legacy single-screen script parses as one screen (old drafts keep working)', () => {
    expect(parseStoryScreens('Pergunta solta? Responde ao story.')).toEqual(['Pergunta solta? Responde ao story.']);
    expect(parseStoryScreens(null)).toEqual([]);
    expect(parseStoryScreens('')).toEqual([]);
  });

  it('rejects the old generic-question format and any wrong screen count', () => {
    expect(storyScreenProblem(['Qual tarefa tua ferramenta não atende? Responde ao story.'])).toBe('count');
    expect(storyScreenProblem([...VALID, 'Tela extra. Responde ao story.'])).toBe('count');
    expect(storyScreenProblem(VALID.slice(0, 2))).toBe('count');
  });

  it('rejects sticker asks the Instagram API cannot publish', () => {
    for (const ask of ['Responde na enquete aqui embaixo.', 'Deixa na caixinha de perguntas.', 'Usa o adesivo de link.', 'Contagem regressiva pro lançamento.']) {
      const screens = [VALID[0], VALID[1], ask];
      expect(storyScreenProblem(screens)).toBe('sticker');
    }
  });

  it('requires a reply CTA on the last screen', () => {
    expect(storyScreenProblem([VALID[0], VALID[1], 'E é isso por hoje, até amanhã.'])).toBe('missing_cta');
    expect(storyScreenProblem([VALID[0], VALID[1], 'Conta aqui: como tu faz hoje?'])).toBeNull();
  });

  it('rejects screens too long to read on a frame', () => {
    const long = 'a'.repeat(241);
    expect(storyScreenProblem([long, VALID[1], VALID[2]])).toBe('too_long');
    expect(storyScreenProblem(['linha 1\nlinha 2\nlinha 3\nlinha 4', VALID[1], VALID[2]])).toBe('too_long');
  });
});

describe('mixed story formats', () => {
  const SINGLE = [
    'Site bonito que não vende é só enfeite.',
    'O que faz o cliente chamar é deixar claro o que tu faz e qual o próximo passo.',
    'Sem isso, ele entra, olha e sai.',
    'Teu site deixa o próximo passo claro? Responde aqui ou chama no Direct.',
  ].join('\n');

  it('alternates sequence and single by story position in the batch', () => {
    expect([0, 1, 2, 3, 4].map(storyFormatAt)).toEqual(['sequence', 'single', 'sequence', 'single', 'sequence']);
  });

  it('accepts a single informative screen: headline + value lines + reply CTA', () => {
    expect(singleStoryProblem(parseStoryScreens(SINGLE))).toBeNull();
    expect(storyFormatProblem(parseStoryScreens(SINGLE), 'single')).toBeNull();
    expect(isInformativeSingle(SINGLE)).toBe(true);
    expect(storyFormatOfScript(SINGLE)).toBe('single');
    expect(storyFormatOfScript(formatStoryScreens(VALID))).toBe('sequence');
    // A legacy short screen regenerates as single, never back to a lone question.
    expect(storyFormatOfScript('Pergunta solta? Responde ao story.')).toBe('single');
    expect(isInformativeSingle('Pergunta solta? Responde ao story.')).toBe(false);
  });

  it('rejects a lone generic question as a single screen (thin)', () => {
    expect(singleStoryProblem(parseStoryScreens('Qual tarefa tua ferramenta atual não atende? Responde ao story.'))).toBe('thin');
    // Headline + CTA with filler body lines is still thin.
    expect(singleStoryProblem(parseStoryScreens('Gancho forte aqui.\na\nb\nResponde ao story ou chama no Direct.'))).toBe('thin');
    // A sequence script is not a single screen, and vice versa.
    expect(singleStoryProblem(VALID)).toBe('count');
  });

  it('rejects sticker asks, a missing reply CTA and overlong single screens', () => {
    expect(singleStoryProblem(parseStoryScreens(SINGLE.replace('Responde aqui ou chama no Direct.', 'Responde na enquete aqui embaixo.')))).toBe('sticker');
    expect(singleStoryProblem(parseStoryScreens(SINGLE.replace('Responde aqui ou chama no Direct.', 'Pensa nisso com calma.')))).toBe('missing_cta');
    expect(singleStoryProblem(parseStoryScreens(`${SINGLE}\nlinha extra\noutra linha`))).toBe('too_long');
  });
});
