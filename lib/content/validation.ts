// Server-side validation of the content draft form (/content). The inputs'
// maxLength/required in the browser are UX only; these checks are the ones
// that count. The allowed pillars and services come from the server (active
// strategy, active services), never from the form.

import { z } from 'zod';
import { readString, type FieldErrors } from '@/lib/auth/validation';
import { CONTENT_LIMITS, REQUIRED_TEXT, type ContentFormat } from './constants';
import { plannedDateError } from './review';
import { isInformativeSingle, parseStoryScreens, singleStoryProblem, storyScreenProblem } from './story';
import type { ContentDraftEdit } from './types';
import { parseObjective } from './validate';

const L = CONTENT_LIMITS;

export type ContentField =
  | 'id'
  | 'title'
  | 'topic'
  | 'concept'
  | 'objective'
  | 'pillar'
  | 'serviceId'
  | 'plannedDate'
  | 'caption'
  | 'script'
  | 'cta'
  | 'visualBrief';

type Parsed<T> = { ok: true; data: T } | { ok: false; fieldErrors: FieldErrors<ContentField> };

const idSchema = z.uuid();
const dateSchema = z.iso.date();
/** updated_at as PostgREST returns it, e.g. 2026-09-30T02:10:11.123456+00:00. */
const timestampSchema = z.iso.datetime({ offset: true });

const oneLine = (value: string) => value.trim().replace(/\s+/g, ' ');
const multiline = (value: string) => value.replace(/\r\n?/g, '\n').trim();
const tooLong = (label: string, max: number) => `${label}: máximo de ${max} caracteres.`;

export function parseContentIdForm(formData: FormData): Parsed<string> {
  const id = idSchema.safeParse(readString(formData, 'content_id'));
  return id.success ? { ok: true, data: id.data } : { ok: false, fieldErrors: { id: 'Conteúdo inválido.' } };
}

export type ContentEditOptions = {
  format: ContentFormat;
  /** Pillars the draft may belong to (active strategy's, plus its current one). */
  pillars: string[];
  /** Service ids the draft may link to (active services, plus its current one). */
  serviceIds: string[];
  /** When set, a changed planned date must be from today up to a year ahead. */
  dateBounds?: { today: string; current: string | null };
};

export function parseContentEditForm(formData: FormData, { format, pillars, serviceIds, dateBounds }: ContentEditOptions): Parsed<{ id: string; edit: ContentDraftEdit }> {
  const id = parseContentIdForm(formData);
  if (!id.ok) return id;
  const errors: FieldErrors<ContentField> = {};

  const title = oneLine(readString(formData, 'title'));
  if (!title) errors.title = 'Informe o título ou gancho.';
  else if (title.length > L.title) errors.title = tooLong('Título', L.title);

  const topic = oneLine(readString(formData, 'topic'));
  if (!topic) errors.topic = 'Informe o tema.';
  else if (topic.length > L.topic) errors.topic = tooLong('Tema', L.topic);

  const concept = oneLine(readString(formData, 'concept'));
  if (!concept) errors.concept = 'Informe a ideia do conteúdo.';
  else if (concept.length > L.concept) errors.concept = tooLong('Ideia', L.concept);

  const objective = parseObjective(readString(formData, 'objective'));
  if (!objective) errors.objective = 'Escolha o objetivo.';

  const pillar = oneLine(readString(formData, 'pillar'));
  if (!pillars.includes(pillar)) errors.pillar = 'Escolha um pilar da estratégia.';

  const rawService = readString(formData, 'service_id').trim();
  const serviceId = rawService || null;
  if (serviceId && !serviceIds.includes(serviceId)) errors.serviceId = 'Escolha um serviço ativo (ou nenhum).';

  const rawDate = readString(formData, 'planned_date').trim();
  const plannedDate = rawDate || null;
  if (plannedDate && !dateSchema.safeParse(plannedDate).success) errors.plannedDate = 'Data inválida.';
  else if (plannedDate && dateBounds) {
    const dateError = plannedDateError(plannedDate, dateBounds);
    if (dateError) errors.plannedDate = dateError;
  }

  const uses = REQUIRED_TEXT[format];
  const caption = format === 'story' ? '' : multiline(readString(formData, 'caption'));
  const script = format === 'post' ? '' : multiline(readString(formData, 'script'));
  if (caption.length > L.caption) errors.caption = tooLong('Legenda', L.caption);
  else if (uses.includes('caption') && !caption) errors.caption = 'Informe a legenda.';
  if (script.length > L.script) errors.script = tooLong('Roteiro', L.script);
  else if (uses.includes('script') && !script) errors.script = format === 'story' ? 'Informe o texto do story.' : 'Informe o roteiro.';
  else if (format === 'story' && script.includes('---')) {
    // Editing a sequence: the 3 screens must stay valid (context, value,
    // question + CTA).
    const problem = storyScreenProblem(parseStoryScreens(script));
    if (problem === 'count') errors.script = 'O story é uma sequência de 3 telas separadas por uma linha com ---.';
    else if (problem === 'too_long') errors.script = 'Cada tela do story tem no máximo 3 linhas curtas.';
    else if (problem === 'sticker') errors.script = 'Story não pode pedir enquete, caixa de pergunta ou adesivo: peça para responder ao story ou chamar no Direct.';
    else if (problem === 'missing_cta') errors.script = 'A última tela do story precisa convidar a responder ao story ou chamar no Direct.';
  } else if (format === 'story' && isInformativeSingle(script)) {
    // Editing a single informative screen: headline + value lines + reply CTA
    // must stay valid. A legacy short single screen is kept as it is.
    const problem = singleStoryProblem(parseStoryScreens(script));
    if (problem === 'thin') errors.script = 'Story de tela única precisa de gancho, pelo menos 2 linhas de conteúdo e o convite no fim.';
    else if (problem === 'too_long') errors.script = 'Story de tela única tem no máximo 5 linhas curtas (gancho, conteúdo e convite).';
    else if (problem === 'sticker') errors.script = 'Story não pode pedir enquete, caixa de pergunta ou adesivo: peça para responder ao story ou chamar no Direct.';
    else if (problem === 'missing_cta') errors.script = 'A última linha do story precisa convidar a responder ao story ou chamar no Direct.';
  }

  const cta = oneLine(readString(formData, 'cta'));
  if (cta.length > L.cta) errors.cta = tooLong('CTA', L.cta);
  const visualBrief = oneLine(readString(formData, 'visual_brief'));
  if (visualBrief.length > L.visualBrief) errors.visualBrief = tooLong('Direção visual', L.visualBrief);

  if (Object.keys(errors).length > 0 || !objective) return { ok: false, fieldErrors: errors };
  return {
    ok: true,
    data: {
      id: id.data,
      edit: {
        title,
        topic,
        concept,
        objective,
        pillar,
        serviceId,
        plannedDate,
        caption: caption || null,
        script: script || null,
        cta: cta || null,
        visualBrief: visualBrief || null,
      },
    },
  };
}

/**
 * Approval form: the content id and the updated_at the approver saw. Any other
 * field a client sends (status, approved_by, organization…) is ignored.
 */
export function parseApprovalForm(formData: FormData): Parsed<{ id: string; expectedUpdatedAt: string }> {
  const id = parseContentIdForm(formData);
  if (!id.ok) return id;
  const expected = timestampSchema.safeParse(readString(formData, 'expected_updated_at').trim());
  if (!expected.success) return { ok: false, fieldErrors: { id: 'Versão do conteúdo inválida. Recarregue a página.' } };
  return { ok: true, data: { id: id.data, expectedUpdatedAt: expected.data } };
}

/** Calendar "move to another day" form: content id + new planned date (validated against today). */
export function parseRescheduleForm(
  formData: FormData,
  { today, current }: { today: string; current: string | null },
): Parsed<{ id: string; plannedDate: string }> {
  const id = parseContentIdForm(formData);
  if (!id.ok) return id;
  const plannedDate = readString(formData, 'planned_date').trim();
  if (!plannedDate) return { ok: false, fieldErrors: { plannedDate: 'Escolha a nova data.' } };
  const error = plannedDateError(plannedDate, { today, current });
  if (error) return { ok: false, fieldErrors: { plannedDate: error } };
  if (plannedDate === current) return { ok: false, fieldErrors: { plannedDate: 'O conteúdo já está planejado para essa data.' } };
  return { ok: true, data: { id: id.data, plannedDate } };
}
