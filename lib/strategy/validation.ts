// Server-side validation of the strategy draft form (what the owner/admin
// reviewed and edited). The inputs' maxLength and the percentage counter in the
// browser are UX only; these checks are the ones that count. Pillars arrive as
// aligned lists (pillar_name[i], pillar_percentage[i]…), one entry per pillar.

import { z } from 'zod';
import { readString, type FieldErrors } from '@/lib/auth/validation';
import { STRATEGY_LIMITS } from './constants';
import { STRATEGY_FORMATS, type StrategyDraftEdit, type StrategyPillar } from './types';
import { foldText } from './validate';

const L = STRATEGY_LIMITS;

export type StrategyField = 'id' | 'objective' | 'summary' | 'pillars' | 'formats';

export type StrategyDraftForm = { id: string; edit: StrategyDraftEdit };

type Parsed<T> = { ok: true; data: T } | { ok: false; fieldErrors: FieldErrors<StrategyField> };

const idSchema = z.uuid();

const tooLong = (max: number) => `máximo de ${max} caracteres`;
const oneLine = (value: string) => value.trim().replace(/\s+/g, ' ');

export function parseStrategyIdForm(formData: FormData): Parsed<string> {
  const id = idSchema.safeParse(readString(formData, 'strategy_id'));
  return id.success ? { ok: true, data: id.data } : { ok: false, fieldErrors: { id: 'Estratégia inválida.' } };
}

function strings(formData: FormData, key: string): string[] {
  return formData.getAll(key).map((value) => (typeof value === 'string' ? value : ''));
}

/** pillar_services[i]: JSON list of service names; only active services of the organization are kept. */
function pillarServices(raw: string, activeServices: string[]): string[] | null {
  if (!raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const byKey = new Map(activeServices.map((name) => [foldText(name), name]));
  const result: string[] = [];
  for (const item of parsed) {
    if (typeof item !== 'string') return null;
    // A service deactivated meanwhile simply drops out.
    const known = byKey.get(foldText(item));
    if (known && !result.includes(known)) result.push(known);
  }
  return result.slice(0, L.pillarServices);
}

export function parseStrategyDraftForm(
  formData: FormData,
  { activeServices }: { activeServices: string[] },
): Parsed<StrategyDraftForm> {
  const id = parseStrategyIdForm(formData);
  if (!id.ok) return id;
  const fieldErrors: FieldErrors<StrategyField> = {};

  const objective = oneLine(readString(formData, 'objective'));
  if (!objective) fieldErrors.objective = 'Informe o objetivo da estratégia.';
  else if (objective.length > L.objective) fieldErrors.objective = `Objetivo: ${tooLong(L.objective)}.`;

  const summary = readString(formData, 'summary').trim();
  if (summary.length > L.summary) fieldErrors.summary = `Resumo: ${tooLong(L.summary)}.`;

  const names = strings(formData, 'pillar_name');
  const descriptions = strings(formData, 'pillar_description');
  const percentages = strings(formData, 'pillar_percentage');
  const topicLists = strings(formData, 'pillar_topics');
  const serviceLists = strings(formData, 'pillar_services');

  const pillars: StrategyPillar[] = [];
  const pillarErrors: string[] = [];
  const aligned = [descriptions, percentages, topicLists, serviceLists].every((list) => list.length === names.length);
  if (!aligned) {
    pillarErrors.push('Os pilares enviados estão incompletos. Recarregue a página e tente novamente.');
  } else if (names.length < L.pillars.min || names.length > L.pillars.max) {
    pillarErrors.push(`Use de ${L.pillars.min} a ${L.pillars.max} pilares.`);
  } else {
    const seen = new Set<string>();
    names.forEach((rawName, index) => {
      const label = `Pilar ${index + 1}`;
      const name = oneLine(rawName);
      const description = descriptions[index].trim();
      const percentage = Number(percentages[index].trim());
      const topics = topicLists[index]
        .split(/\r?\n/)
        .map(oneLine)
        .filter(Boolean);
      const services = pillarServices(serviceLists[index], activeServices);

      if (!name) pillarErrors.push(`${label}: informe o nome.`);
      else if (name.length > L.pillarName) pillarErrors.push(`${label}: nome com ${tooLong(L.pillarName)}.`);
      else if (seen.has(foldText(name))) pillarErrors.push(`${label}: já existe um pilar com esse nome.`);
      seen.add(foldText(name));
      if (description.length > L.pillarDescription) pillarErrors.push(`${label}: descrição com ${tooLong(L.pillarDescription)}.`);
      if (!percentages[index].trim() || !Number.isInteger(percentage) || percentage < 1 || percentage > 100) {
        pillarErrors.push(`${label}: o percentual deve ser um número inteiro de 1 a 100.`);
      }
      if (topics.length > L.topics.items) pillarErrors.push(`${label}: no máximo ${L.topics.items} temas.`);
      if (topics.some((topic) => topic.length > L.topics.length)) pillarErrors.push(`${label}: cada tema com ${tooLong(L.topics.length)}.`);
      if (services === null) pillarErrors.push(`${label}: serviços inválidos.`);

      pillars.push({ name, description, percentage, topics: [...new Set(topics)], services: services ?? [] });
    });

    if (pillarErrors.length === 0) {
      const total = pillars.reduce((sum, pillar) => sum + pillar.percentage, 0);
      if (total !== 100) pillarErrors.push(`A soma dos percentuais precisa ser 100% (agora: ${total}%).`);
    }
  }
  if (pillarErrors.length > 0) fieldErrors.pillars = pillarErrors.join(' ');

  const formatPurposes = {} as StrategyDraftEdit['formatPurposes'];
  for (const format of STRATEGY_FORMATS) {
    const purpose = readString(formData, `format_${format}_purpose`).trim();
    if (purpose.length > L.formatPurpose) fieldErrors.formats = `Cada formato: ${tooLong(L.formatPurpose)}.`;
    formatPurposes[format] = purpose;
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, data: { id: id.data, edit: { objective, summary, pillars, formatPurposes } } };
}
