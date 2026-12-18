// Story formats: stories alternate between two informative formats, decided
// by the planner (plan.ts) in batch order — never random:
//  - 'sequence': 3 screens (context/hook → value → specific question + CTA),
//    stored in the content's script separated by a line with only "---". The
//    Creative Engine renders one frame per screen (one generated image and
//    one overlay per screen) and publishing posts the frames in order.
//  - 'single': ONE informative screen — a strong headline line, 2–3 lines of
//    value and a closing reply-CTA line. Never a lone generic question.
// Legacy stories (a single short screen, no separator) still parse as one
// screen so old drafts keep working.
//
// No stickers: the Instagram API cannot publish poll/question/quiz/link
// stickers, so a screen must never ask for one — engagement is "responda ao
// story ou chame no Direct". Pure (no server imports): UI and server share it.

/** The two story formats the planner alternates between. */
export type StoryFormat = 'sequence' | 'single';

/**
 * Format of the story at `position` (0-based) among the stories of a batch:
 * 1st story = 3-screen sequence, 2nd = single informative screen, 3rd =
 * sequence, and so on. Deterministic, so a week always mixes both.
 */
export function storyFormatAt(position: number): StoryFormat {
  return position % 2 === 0 ? 'sequence' : 'single';
}

/** Screens in a story sequence. */
export const STORY_SCREEN_COUNT = 3;

/** Line that separates two screens in the script. */
export const STORY_SCREEN_SEPARATOR = '---';

/** Role of each screen, in order (UI labels). */
export const STORY_SCREEN_ROLES = ['Contexto', 'Informação', 'Pergunta e CTA'] as const;

/** Per-screen text limits: short enough to read on a phone frame. */
export const STORY_SCREEN_LIMITS = { lines: 3, chars: 240 } as const;

/**
 * Single informative screen: headline line + 2–3 value lines + reply-CTA line
 * (4–5 lines). The headline and the rest respect the creative overlay limits
 * (headline 90, body 200 in lib/creative/planner.ts), so the whole text is
 * always drawn on the frame, never dropped for length.
 */
export const STORY_SINGLE_LIMITS = { minLines: 4, maxLines: 5, headlineChars: 90, bodyChars: 200, minBodyChars: 60 } as const;

/** "Tela 2: ", "Slide 3 - " — a frame label the model sometimes adds (never shown). */
const SCREEN_LABEL = /^(?:tela|slide|parte)\s*\d+[^:\n]{0,20}[:–-]\s*/i;

/** Asks for a sticker the Instagram API cannot publish. */
const STICKER_ASK =
  /\b(enquete|caix(?:a|inha) de perguntas?|quiz|teste de conhecimentos?|contagem regressiva|adesivo|sticker|link na tela|arrasta pra cima|arraste para cima)\b/i;

/** The closing line must invite a reply (the only engagement a story can ask for). */
const REPLY_CTA = /\b(responde|responder|responda|direct|chama|chamar|manda|mandar|comenta|comentar|fala com|conta pra gente|conta aqui)\b/i;

/**
 * The screens of a story script, labels stripped, empty ones dropped.
 * A script without the separator is one screen (single or legacy format).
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

/** Non-empty lines of a single screen. */
export function storyScreenLines(screen: string): string[] {
  return screen
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * True when a script is a new single informative screen (headline + value
 * lines + CTA), as opposed to a legacy short single screen. The creative
 * planner draws the informative text on the frame only in this case.
 */
export function isInformativeSingle(script: string | null | undefined): boolean {
  const screens = parseStoryScreens(script);
  return screens.length === 1 && storyScreenLines(screens[0]).length >= STORY_SINGLE_LIMITS.minLines;
}

/**
 * The format a script already is, for drafts generated before the format was
 * recorded: 3 screens = sequence, anything else = single (a legacy short
 * screen regenerates as an informative single, never back to a lone question).
 */
export function storyFormatOfScript(script: string | null | undefined): StoryFormat {
  return parseStoryScreens(script).length === STORY_SCREEN_COUNT ? 'sequence' : 'single';
}

export type StoryScreenProblem = 'count' | 'too_long' | 'sticker' | 'missing_cta' | 'thin';

/**
 * Why a generated story does not follow the 3-screen sequence format, or null
 * when it does. Generation validation drops pieces with a problem (the prompt
 * asks for exactly this format); editing an old draft is not blocked by it.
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

/**
 * Why a generated story does not follow the single informative screen format,
 * or null when it does: exactly one screen of 4–5 lines — headline, at least
 * 2 lines of real content, closing reply CTA. A lone generic question (the
 * old format) is 'thin': no headline-plus-content structure, no story.
 */
export function singleStoryProblem(screens: readonly string[]): StoryScreenProblem | null {
  if (screens.length !== 1) return 'count';
  const [screen] = screens;
  if (STICKER_ASK.test(screen)) return 'sticker';
  const lines = storyScreenLines(screen);
  if (lines.length < STORY_SINGLE_LIMITS.minLines) return 'thin';
  if (lines.length > STORY_SINGLE_LIMITS.maxLines) return 'too_long';
  const [headline, ...rest] = lines;
  const bodyLines = rest.slice(0, -1);
  if (bodyLines.join(' ').length < STORY_SINGLE_LIMITS.minBodyChars) return 'thin';
  if (headline.length > STORY_SINGLE_LIMITS.headlineChars || rest.join(' ').length > STORY_SINGLE_LIMITS.bodyChars) return 'too_long';
  if (!REPLY_CTA.test(lines[lines.length - 1])) return 'missing_cta';
  return null;
}

/** Format check for the slot's story format (generation validation). */
export function storyFormatProblem(screens: readonly string[], format: StoryFormat): StoryScreenProblem | null {
  return format === 'sequence' ? storyScreenProblem(screens) : singleStoryProblem(screens);
}
