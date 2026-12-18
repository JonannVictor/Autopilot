// Validation of the visual brief written by the model (task "creative_brief").
// Nothing in the answer is trusted:
//  - closed sets (style, overlay mode, position, logo usage) fall back to safe
//    values; the overlay never asks for text the plan does not have; the logo
//    is used only when the Brand Brain has one;
//  - colors are kept only when they are brand colors (never invented ones);
//  - the descriptive fields go to the image model: a sentence that mentions
//    text, letters, logos, numbers, prices or other commercial terms is
//    removed (it could make the image model draw text or an offer), and so is
//    one with a Brand Brain forbidden word;
//  - every field is cut to its limit.
// What was removed or replaced is recorded in brief.warnings.

import type { BrandContext } from '@/lib/ai/types';
import { cleanText, forbiddenMatcher } from '@/lib/strategy/validate';
import { CreativeError } from './errors';
import { BRIEF_LIMITS } from './prompt';
import type { BriefModelOutput } from './schema';
import { BRIEF_STYLES, BRIEF_VERSION, OVERLAY_MODES, type BriefStyle, type CreativeBrief, type CreativePlan, type FrameScene, type OverlayMode } from './types';

const L = BRIEF_LIMITS;

/**
 * Words that must not reach the image model in a description (English and
 * Portuguese): text and marks, numbers, offers and contacts.
 */
const RISKY_TERMS =
  /\b(texts?|lettering|letters?|words?|typograph\w*|typefaces?|fonts?|captions?|headlines?|titles?|slogans?|quotes?|logos?|logotypes?|brand ?marks?|watermarks?|signs?|signage|signboards?|labels?|banners?|posters?|price\w*|discounts?|sales?|promo\w*|offers?|coupons?|phones?|addresses|address|whatsapp|texto|letras?|palavras?|t[ií]tulo|legenda|marca d'?[aá]gua|placas?|letreiros?|r[oó]tulos?|pre[cç]os?|descontos?|promo[cç][aã]o|ofertas?|cupom|telefone|endere[cç]o|hor[aá]rios?)\b/i;
/** Digits, currency, percent, @handles, links ("3D" is rewritten before the check). */
const RISKY_SYMBOLS = /\d|[%$€£@]|r\$|https?:|www\./i;
const without3d = (value: string) => value.replace(/\b3d\b/gi, 'three-dimensional');

/**
 * Harmless mentions removed BEFORE the risk check: the frame ratio ("vertical
 * 4:5 framing") and the reserved text area ("room for a headline overlay",
 * "kept clean for the headline"). The code adds its own text-area instruction
 * (prompt.ts), so these clauses carry nothing the image model needs — and
 * dropping the whole sentence for them would throw the scene away.
 */
const HARMLESS_CLAUSES: [RegExp, string][] = [
  [/\(?\b\d{1,2}\s*[:x×]\s*\d{1,2}\b\)?/gi, ''],
  [
    /,?\s*(?:with|leaving|keeping|and|plus)?\s*(?:(?:ample|enough|plenty of|generous|clean|open|empty|free|clear|negative|calm)\s+)*(?:room|space|area|copy ?space|negative space)\s+(?:reserved\s+|left\s+)?for\s+(?:a\s+|the\s+)?(?:later\s+)?(?:headline|text|title|copy|caption|overlay)(?:\s+(?:overlay|placement|area|band))?/gi,
    '',
  ],
  [/\b(?:reserved|kept|left|keep(?:ing)?)\s+(?:clean\s+|clear\s+|open\s+|free\s+|uncluttered\s+|and\s+)*(?:for|to)\s+(?:the\s+)?(?:headline|text|title|copy|overlay)(?:\s+(?:placement|overlay|area))?/gi, 'kept calm'],
  [/\bfor\s+(?:the\s+)?(?:later\s+)?(?:headline|text|title|copy)\s+(?:placement|overlay)\b/gi, ''],
];

function withoutHarmlessClauses(value: string): string {
  let text = value;
  for (const [pattern, replacement] of HARMLESS_CLAUSES) text = text.replace(pattern, replacement);
  return text.replace(/\s+([,.;])/g, '$1').replace(/,\s*\./g, '.').replace(/\s{2,}/g, ' ').trim();
}

const DEFAULTS = {
  environment: 'A simple setting coherent with the subject',
  composition: 'Balanced composition with the subject well framed',
  mood: 'Warm and professional',
  lighting: 'Soft natural light',
} as const;

function sentences(value: string): string[] {
  return value
    .split(/(?<=[.!?;])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

type Sanitizer = (value: string, max: number) => { text: string; removed: number };

function createSanitizer(context: BrandContext): Sanitizer {
  const forbidden = forbiddenMatcher(context.brand.forbiddenWords);
  return (value, max) => {
    const kept: string[] = [];
    let removed = 0;
    for (const sentence of sentences(withoutHarmlessClauses(value.replace(/\s+/g, ' ')))) {
      const plain = without3d(sentence);
      if (RISKY_TERMS.test(plain) || RISKY_SYMBOLS.test(plain) || forbidden(sentence)) {
        removed++;
        continue;
      }
      kept.push(sentence);
    }
    return { text: cleanText(kept.join(' '), max), removed };
  };
}

function pick<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (allowed as readonly string[]).includes(normalized) ? (normalized as T) : fallback;
}

export function validateBrief(
  output: BriefModelOutput,
  plan: CreativePlan,
  context: BrandContext,
  { writtenBy = null }: { writtenBy?: CreativeBrief['writtenBy'] } = {},
): CreativeBrief {
  const warnings: string[] = [];
  const sanitize = createSanitizer(context);

  const field = (name: string, value: string, max: number, fallback?: string): string => {
    const { text, removed } = sanitize(value, max);
    if (removed > 0) warnings.push(`${name}: ${removed === 1 ? 'uma frase removida' : `${removed} frases removidas`} (texto, número ou termo comercial)`);
    if (text || !fallback) return text;
    warnings.push(`${name}: substituído por um valor neutro`);
    return fallback;
  };

  // The concept and the subject stand in for each other; without both there is no image to ask for.
  let visualConcept = field('visual_concept', output.visual_concept, L.visualConcept);
  let subject = field('subject', output.subject, L.subject);
  if (!visualConcept && !subject) {
    console.warn('[creative] brief rejected: no usable concept or subject', JSON.stringify(warnings));
    throw new CreativeError('brief_failed');
  }
  if (!visualConcept) {
    visualConcept = cleanText(subject, L.visualConcept);
    warnings.push('visual_concept: substituído pelo assunto');
  }
  if (!subject) {
    subject = cleanText(visualConcept, L.subject);
    warnings.push('subject: substituído pelo conceito');
  }
  const environment = field('environment', output.environment, L.environment, DEFAULTS.environment);
  const composition = field('composition', output.composition, L.composition, DEFAULTS.composition);
  const mood = field('mood', output.mood, L.mood, DEFAULTS.mood);
  const lighting = field('lighting', output.lighting, L.lighting, DEFAULTS.lighting);

  const style: BriefStyle = pick(output.style, BRIEF_STYLES, 'photographic');

  // Only brand colors, in the order the model chose them; none invented.
  const brand = new Set(plan.brandColors);
  const chosen = [...new Set(output.color_palette.map((color) => color.trim().toLowerCase()))].filter((color) => brand.has(color));
  if (output.color_palette.length > chosen.length) warnings.push('color_palette: cores fora do Brand Brain ignoradas');
  const colorPalette = (chosen.length > 0 ? chosen : plan.brandColors).slice(0, 3);

  // The overlay never asks for text the plan does not have. A story written
  // from its script (sequence or single informative screen) always draws its
  // screens (that is the content); the model only chooses the position.
  const fromScript = plan.framesFromScript;
  let mode: OverlayMode = pick(output.text_overlay, OVERLAY_MODES, plan.overlay.headline ? 'headline' : 'none');
  if (fromScript) mode = plan.frames[plan.frames.length - 1].cta ? 'headline_cta' : 'headline';
  else if (!plan.overlay.headline) mode = 'none';
  else if (mode === 'headline_cta' && !plan.overlay.cta) mode = 'headline';
  const position = output.text_position.trim().toLowerCase() === 'top' ? 'top' : 'bottom';

  const negativeConstraints = output.negative_constraints
    .map((item) => cleanText(item, L.negativeConstraint))
    .filter((item) => item && !RISKY_SYMBOLS.test(without3d(item)))
    .slice(0, L.negativeConstraints);

  // Story sequence: one scene direction per screen, sanitized like the main
  // fields. A screen the model left out (or whose scene was removed whole)
  // falls back to the brief's main scene — the sequence still gets one
  // generated image per screen, and the fallback is recorded.
  let frameScenes: FrameScene[] | undefined;
  if (plan.frames.length > 1) {
    if (output.frames.length !== plan.frames.length) {
      warnings.push(`frames: esperadas ${plan.frames.length} cenas (uma por tela), recebidas ${output.frames.length}`);
    }
    frameScenes = plan.frames.map((_, index) => {
      const raw = output.frames[index];
      const sceneField = (name: string, value: string | undefined, max: number, fallback: string): string =>
        value === undefined ? fallback : field(`frames[${index}].${name}`, value, max, fallback);
      let sceneConcept = sceneField('visual_concept', raw?.visual_concept, L.visualConcept, visualConcept);
      let sceneSubject = sceneField('subject', raw?.subject, L.subject, subject);
      if (!sceneConcept) sceneConcept = cleanText(sceneSubject, L.visualConcept);
      if (!sceneSubject) sceneSubject = cleanText(sceneConcept, L.subject);
      return {
        visualConcept: sceneConcept,
        subject: sceneSubject,
        environment: sceneField('environment', raw?.environment, L.environment, environment),
        composition: sceneField('composition', raw?.composition, L.composition, composition),
      };
    });
  }

  return {
    version: BRIEF_VERSION,
    format: plan.format,
    preset: plan.preset,
    aspectRatio: plan.aspectRatio,
    width: plan.width,
    height: plan.height,
    visualConcept,
    subject,
    environment,
    composition,
    mood,
    lighting,
    style,
    colorPalette,
    textOverlay: {
      mode,
      position,
      headline: mode === 'none' ? null : plan.overlay.headline,
      cta: mode === 'headline_cta' ? plan.frames[plan.frames.length - 1].cta : null,
    },
    frames: fromScript && mode !== 'none' ? plan.frames : undefined,
    frameScenes,
    // Portuguese guidance for the overlay; not sent to the image model.
    typographyGuidance: cleanText(output.typography_guidance.replace(/\s+/g, ' '), L.typographyGuidance),
    logoUsage: plan.logoUrl && output.logo_usage.trim().toLowerCase() !== 'none' ? 'corner' : 'none',
    logoSource: plan.logoUrl,
    negativeConstraints,
    warnings,
    writtenBy,
    recomposedFrom: null,
  };
}
