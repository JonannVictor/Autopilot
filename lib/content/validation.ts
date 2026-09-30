// Server-side validation of the content draft form (/content). The inputs'
// maxLength/required in the browser are UX only; these checks are the ones
// that count. The allowed pillars and services come from the server (active
// strategy, active services), never from the form.

import { z } from 'zod';
import { readString, type FieldErrors } from '@/lib/auth/validation';
import { CONTENT_LIMITS, REQUIRED_TEXT, type ContentFormat } from './constants';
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
};

export function parseContentEditForm(formData: FormData, { format, pillars, serviceIds }: ContentEditOptions): Parsed<{ id: string; edit: ContentDraftEdit }> {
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

  const uses = REQUIRED_TEXT[format];
  const caption = format === 'story' ? '' : multiline(readString(formData, 'caption'));
  const script = format === 'post' ? '' : multiline(readString(formData, 'script'));
  if (caption.length > L.caption) errors.caption = tooLong('Legenda', L.caption);
  else if (uses.includes('caption') && !caption) errors.caption = 'Informe a legenda.';
  if (script.length > L.script) errors.script = tooLong('Roteiro', L.script);
  else if (uses.includes('script') && !script) errors.script = format === 'story' ? 'Informe as telas do story.' : 'Informe o roteiro.';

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
