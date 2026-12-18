// Validation of the model's content: never trust the output as it comes.
//  - slots: one piece per planned slot; format, pillar and date always come
//    from the plan, never from the model; unknown or repeated slots are ignored;
//  - limits: trims and cuts every text to the app limits (captions and
//    scripts keep their line breaks);
//  - forbidden words (Brand Brain): a title/topic with one drops the piece,
//    sentences with one are removed from the other texts;
//  - commercial claims (claims.ts): prices, promotions, hours, addresses,
//    contacts, results and guarantees not stated in the Brand Brain — same
//    treatment as forbidden words;
//  - services: only active services of the Brand Brain (names matched
//    ignoring case/accents); anything else is dropped with a warning;
//  - format: the texts each format needs (REQUIRED_TEXT) must survive the
//    cleaning, texts a format does not use are discarded;
//  - story format (story.ts): the slot's format — a 3-screen sequence or a
//    single informative screen (headline + value lines + reply CTA), never a
//    lone generic question, no sticker ask; anything else is dropped;
//  - repetition (dedupe.ts): pieces repeating the history or another piece of
//    the batch are dropped.

import type { BrandContext } from '@/lib/ai/types';
import { cleanText, foldText, forbiddenMatcher } from '@/lib/strategy/validate';
import { CLAIM_LABELS, createClaimGuard, type ClaimKind } from './claims';
import { CONTENT_LIMITS, CONTENT_OBJECTIVES, OBJECTIVE_LABELS, REQUIRED_TEXT, type ContentObjective } from './constants';
import { contentHash, findRepeated, type Comparable } from './dedupe';
import type { ContentModelPiece } from './schema';
import { formatStoryScreens, parseStoryScreens, storyFormatProblem } from './story';
import { cleanMultiline, removeSentences } from './text';
import type { ContentDraft, ContentHistoryEntry, ContentSlot } from './types';

const L = CONTENT_LIMITS;
const MAX_BATCH_WARNINGS = 6;

export type ContentErrorCode = 'invalid_output';

/** The model answered, but nothing usable came out of it. */
export class ContentError extends Error {
  constructor(readonly code: ContentErrorCode) {
    super(`content:${code}`);
    this.name = 'ContentError';
  }
}

type DropReason = 'unanswered' | 'incomplete' | 'forbidden' | 'claims' | 'repeated';

export type ValidatedContent = {
  drafts: ContentDraft[];
  /** Batch-level notes for the user (dropped pieces and why). */
  warnings: string[];
  dropped: Record<DropReason, number>;
};

export type ContentValidationInput = {
  slots: ContentSlot[];
  context: BrandContext;
  /** Names of the organization's inactive services (never promoted). */
  inactiveServices: string[];
  /** Content already produced (repetition check). */
  history: Pick<ContentHistoryEntry, 'format' | 'title' | 'topic' | 'contentHash'>[];
};

/** "conversão", "Conversion" → "conversion"; null when it is not one of the objectives. */
export function parseObjective(value: string): ContentObjective | null {
  const folded = foldText(value);
  for (const objective of CONTENT_OBJECTIVES) {
    if (folded === objective || folded === foldText(OBJECTIVE_LABELS[objective])) return objective;
  }
  return null;
}

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many.replace('{n}', String(count));
}

export function validateContentBatch(pieces: ContentModelPiece[], input: ContentValidationInput): ValidatedContent {
  const { slots, context } = input;
  const isForbidden = forbiddenMatcher(context.brand.forbiddenWords);
  const guard = createClaimGuard(context, { inactiveServices: input.inactiveServices });
  const activeByKey = new Map(context.services.map((service) => [foldText(service.name), service]));
  const inactiveKeys = new Set(input.inactiveServices.map(foldText));

  const dropped: Record<DropReason, number> = { unanswered: 0, incomplete: 0, forbidden: 0, claims: 0, repeated: 0 };
  const drafts: ContentDraft[] = [];
  const earlier: Comparable[] = input.history.map((item) => ({ format: item.format, title: item.title, topic: item.topic, contentHash: item.contentHash }));
  const filled = new Set<number>();

  for (const piece of pieces) {
    const slot = slots.find((candidate) => candidate.index === Math.round(piece.slot));
    if (!slot || filled.has(slot.index)) continue;

    const title = cleanText(piece.title, L.title);
    const topic = cleanText(piece.topic, L.topic) || cleanText(slot.suggestedTopic ?? '', L.topic);
    if (!title || !topic) {
      dropped.incomplete++;
      continue;
    }
    if (isForbidden(title) || isForbidden(topic)) {
      dropped.forbidden++;
      continue;
    }
    if (guard.unsupported(`${title}\n${topic}`).length > 0) {
      dropped.claims++;
      continue;
    }

    // Prose: forbidden words and unsupported claims are removed sentence by sentence.
    let forbiddenRemoved = 0;
    const claimKinds = new Set<ClaimKind>();
    const prose = (value: string, max: number, multiline = false) => {
      const cleaned = multiline ? cleanMultiline(value, max) : cleanText(value, max);
      const result = removeSentences(cleaned, (sentence) => {
        if (isForbidden(sentence)) {
          forbiddenRemoved++;
          return true;
        }
        const kinds = guard.unsupported(sentence);
        kinds.forEach((kind) => claimKinds.add(kind));
        return kinds.length > 0;
      });
      return result.text;
    };

    const uses = REQUIRED_TEXT[slot.format];
    const caption = slot.format === 'story' ? '' : prose(piece.caption, L.caption, true);
    let script = slot.format === 'post' ? '' : prose(piece.script, L.script, true);
    const concept = prose(piece.concept, L.concept);
    const cta = prose(piece.cta, L.cta);
    const visualBrief = prose(piece.visualBrief, L.visualBrief);
    const texts = { caption, script };
    if (!concept || uses.some((field) => !texts[field])) {
      dropped.incomplete++;
      continue;
    }
    // A story follows its slot's format: a 3-screen sequence (context, value,
    // question + CTA) or a single informative screen (headline, value lines,
    // reply CTA). A script outside that format (one generic question, a
    // sticker ask, no reply CTA) is dropped instead of reaching review
    // half-formed. The screens of one story are one piece, so the repetition
    // check below compares the piece (title/topic) — never screen against
    // screen.
    if (slot.format === 'story') {
      const screens = parseStoryScreens(script);
      if (storyFormatProblem(screens, slot.storyFormat ?? 'sequence')) {
        dropped.incomplete++;
        continue;
      }
      script = formatStoryScreens(screens);
    }

    const repeated = findRepeated({ format: slot.format, title, topic }, earlier);
    if (repeated) {
      dropped.repeated++;
      continue;
    }

    const warnings: string[] = [];
    let serviceId: string | null = null;
    const serviceName = piece.service.trim();
    if (serviceName) {
      const service = activeByKey.get(foldText(serviceName));
      if (service) serviceId = service.id;
      else if (inactiveKeys.has(foldText(serviceName))) warnings.push('A IA ligou este conteúdo a um serviço inativo; o vínculo foi removido.');
      else warnings.push('A IA citou um serviço que não está no Brand Brain; o vínculo foi removido.');
    }
    if (claimKinds.size > 0) {
      const labels = [...claimKinds].map((kind) => CLAIM_LABELS[kind]).join(', ');
      warnings.push(`Trechos com informação não confirmada no Brand Brain (${labels}) foram removidos.`);
    }
    if (forbiddenRemoved > 0) warnings.push('Trechos com palavras proibidas do Brand Brain foram removidos.');

    const objective = parseObjective(piece.objective) ?? (serviceId ? 'conversion' : 'engagement');
    const hash = contentHash({ format: slot.format, title, topic });
    filled.add(slot.index);
    earlier.push({ format: slot.format, title, topic, contentHash: hash });
    drafts.push({
      slot: slot.index,
      format: slot.format,
      storyFormat: slot.format === 'story' ? (slot.storyFormat ?? 'sequence') : null,
      pillar: slot.pillar,
      plannedDate: slot.plannedDate,
      topic,
      objective,
      serviceId,
      concept,
      title,
      caption: caption || null,
      script: script || null,
      cta: cta || null,
      visualBrief: visualBrief || null,
      contentHash: hash,
      suggestedTopic: slot.suggestedTopic,
      warnings: warnings.slice(0, L.warnings),
    });
  }

  dropped.unanswered = slots.length - filled.size - dropped.incomplete - dropped.forbidden - dropped.claims - dropped.repeated;

  const warnings: string[] = [];
  if (dropped.repeated > 0) {
    warnings.push(plural(dropped.repeated, '1 conteúdo repetia um conteúdo existente e foi descartado.', '{n} conteúdos repetiam conteúdos existentes e foram descartados.'));
  }
  if (dropped.claims > 0) {
    warnings.push(
      plural(
        dropped.claims,
        '1 conteúdo trazia no título informação comercial que não está no Brand Brain e foi descartado.',
        '{n} conteúdos traziam no título informação comercial que não está no Brand Brain e foram descartados.',
      ),
    );
  }
  if (dropped.forbidden > 0) {
    warnings.push(plural(dropped.forbidden, '1 conteúdo usava palavras proibidas e foi descartado.', '{n} conteúdos usavam palavras proibidas e foram descartados.'));
  }
  if (dropped.incomplete + dropped.unanswered > 0) {
    warnings.push(
      plural(
        dropped.incomplete + dropped.unanswered,
        '1 conteúdo veio incompleto da IA e ficou de fora.',
        '{n} conteúdos vieram incompletos da IA e ficaram de fora.',
      ),
    );
  }

  return { drafts, warnings: warnings.slice(0, MAX_BATCH_WARNINGS), dropped };
}
