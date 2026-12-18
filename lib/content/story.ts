// Story sequence format: a story is a sequence of 3 informative screens
// (context/hook → value → specific question + CTA), stored in the content's
// script separated by a line with only "---". The Creative Engine renders one
// frame per screen (same base image, one overlay per screen) and publishing
// posts the frames in order. Legacy stories (a single screen, no separator)
// still parse as one screen so old drafts keep working.
//
// No stickers: the Instagram API cannot publish poll/question/quiz/link
// stickers, so a screen must never ask for one — engagement is "responda ao
// story ou chame no Direct". Pure (no server imports): UI and server share it.

/** Screens in a story sequence. */
export const STORY_SCREEN_COUNT = 3;

/** Line that separates two screens in the script. */
export const STORY_SCREEN_SEPARATOR = '---';

/** Role of each screen, in order (UI labels). */
export const STORY_SCREEN_ROLES = ['Contexto', 'Informação', 'Pergunta e CTA'] as const;

/** Per-screen text limits: short enough to read on a phone frame. */
export const STORY_SCREEN_LIMITS = { lines: 3, chars: 240 } as const;

/** "Tela 2: ", "Slide 3 - " — a frame label the model sometimes adds (never shown). */
const SCREEN_LABEL = /^(?:tela|slide|parte)\s*\d+[^:\n]{0,20}[:–-]\s*/i;

/** Asks for a sticker the Instagram API cannot publish. */
const STICKER_ASK =
  /\b(enquete|caix(?:a|inha) de perguntas?|quiz|teste de conhecimentos?|contagem regressiva|adesivo|sticker|link na tela|arrasta pra cima|arraste para cima)\b/i;

/** Screen 3 must invite a reply (the only engagement a story can ask for). */
const REPLY_CTA = /\b(responde|responder|responda|direct|chama|chamar|manda|mandar|comenta|comentar|fala com|conta pra gente|conta aqui)\b/i;

/**
 * The screens of a story script, labels stripped, empty ones dropped.
 * A script without the separator is one screen (legacy format).
 */
export function parseStoryScreens(script: string | null | undefined): string[] {
  if (!script) return [];
  return script
    .split(/^\s*-{3,}\s*$/m)
    .map((screen) =>
      screen
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, index) => (index === 0 ? line.replace(SCREEN_LABEL, '').trim() : line))
        .filter(Boolean)
        .join('\n')
        .trim(),
    )
    .filter(Boolean);
}

/** The canonical script text of a story sequence. */
export function formatStoryScreens(screens: readonly string[]): string {
  return screens.map((screen) => screen.trim()).filter(Boolean).join(`\n${STORY_SCREEN_SEPARATOR}\n`);
}

export type StoryScreenProblem = 'count' | 'too_long' | 'sticker' | 'missing_cta';

/**
 * Why a generated story does not follow the 3-screen format, or null when it
 * does. Generation validation drops pieces with a problem (the prompt asks
 * for exactly this format); editing an old draft is not blocked by it.
 */
export function storyScreenProblem(screens: readonly string[]): StoryScreenProblem | null {
  if (screens.length !== STORY_SCREEN_COUNT) return 'count';
  for (const screen of screens) {
    if (screen.length > STORY_SCREEN_LIMITS.chars || screen.split('\n').length > STORY_SCREEN_LIMITS.lines) return 'too_long';
    if (STICKER_ASK.test(screen)) return 'sticker';
  }
  if (!REPLY_CTA.test(screens[STORY_SCREEN_COUNT - 1])) return 'missing_cta';
  return null;
}
