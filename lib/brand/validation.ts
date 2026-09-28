// Server-side validation for the Brand Brain and services forms. The browser's
// maxLength/required/type attributes are UX only; these checks are the ones
// that count. The database repeats the size bounds as CHECK constraints
// (migration 0010) for writes that bypass the app.

import { z } from 'zod';
import { readString, type FieldErrors } from '@/lib/auth/validation';
import {
  normalizeOrganizationInput,
  validateOrganizationInput,
  type OrganizationFormField,
  type OrganizationFormInput,
} from '@/lib/organization/validation';
import type { BrandProfileInput, ServiceInput } from './types';
import { BRAND_LIMITS, type ListLimit } from './limits';
import { isHttpsUrl } from './url';

export { BRAND_LIMITS };

const tooLong = (max: number) => `Máximo de ${max} caracteres.`;

/** Trimmed text; empty becomes null (stored as NULL). */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, tooLong(max))
    .transform((value) => value || null);

/** Collapses inner whitespace, drops empty items and case-insensitive duplicates. */
export function cleanList(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const item = raw.trim().replace(/\s+/g, ' ');
    const key = item.toLocaleLowerCase('pt-BR');
    if (!item || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

const textList = ({ items, length }: ListLimit) =>
  z
    .array(z.string().trim().max(length, `Cada item pode ter no máximo ${length} caracteres.`))
    .transform(cleanList)
    .pipe(z.array(z.string()).max(items, `Máximo de ${items} itens.`));

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const brandProfileSchema = z.object({
  toneOfVoice: optionalText(BRAND_LIMITS.toneOfVoice),
  audience: optionalText(BRAND_LIMITS.audience),
  context: optionalText(BRAND_LIMITS.context),
  logoUrl: z
    .string()
    .trim()
    .max(BRAND_LIMITS.logoUrl, tooLong(BRAND_LIMITS.logoUrl))
    .refine((value) => !value || isHttpsUrl(value), 'Informe uma URL válida começando com https://.')
    .transform((value) => value || null),
  persona: z.object({
    name: z.string().trim().max(BRAND_LIMITS.personaName, tooLong(BRAND_LIMITS.personaName)),
    description: z.string().trim().max(BRAND_LIMITS.personaDescription, tooLong(BRAND_LIMITS.personaDescription)),
    pains: textList(BRAND_LIMITS.personaItems),
    desires: textList(BRAND_LIMITS.personaItems),
  }),
  objectives: textList(BRAND_LIMITS.objectives),
  differentials: textList(BRAND_LIMITS.differentials),
  forbiddenWords: textList(BRAND_LIMITS.forbiddenWords),
  colors: z
    .array(
      z.object({
        hex: z
          .string()
          .trim()
          .regex(HEX_COLOR, 'Cor inválida: use o formato #RRGGBB.')
          .transform((hex) => hex.toUpperCase()),
        name: z.string().trim().max(BRAND_LIMITS.colorName, `O nome da cor pode ter no máximo ${BRAND_LIMITS.colorName} caracteres.`),
      }),
    )
    .max(BRAND_LIMITS.colors, `Máximo de ${BRAND_LIMITS.colors} cores.`),
});

// -----------------------------------------------------------------------------
// Brand Brain form (organization + brand profile, saved together)
// -----------------------------------------------------------------------------

export type BrandBrainField =
  | OrganizationFormField
  | 'tone_of_voice'
  | 'audience'
  | 'persona_name'
  | 'persona_description'
  | 'persona_pains'
  | 'persona_desires'
  | 'objectives'
  | 'differentials'
  | 'forbidden_words'
  | 'brand_context'
  | 'colors'
  | 'logo_url';

/** brandProfileSchema path → form field that shows the error. */
const PROFILE_PATH_TO_FIELD: Record<string, BrandBrainField> = {
  toneOfVoice: 'tone_of_voice',
  audience: 'audience',
  context: 'brand_context',
  logoUrl: 'logo_url',
  'persona.name': 'persona_name',
  'persona.description': 'persona_description',
  'persona.pains': 'persona_pains',
  'persona.desires': 'persona_desires',
  objectives: 'objectives',
  differentials: 'differentials',
  forbiddenWords: 'forbidden_words',
  colors: 'colors',
};

export type BrandBrainFormResult =
  | { ok: true; organization: OrganizationFormInput; profile: BrandProfileInput }
  | { ok: false; fieldErrors: FieldErrors<BrandBrainField> };

export function readStrings(formData: FormData, key: string): string[] {
  return formData.getAll(key).filter((value): value is string => typeof value === 'string');
}

export function parseBrandBrainForm(formData: FormData): BrandBrainFormResult {
  const organization = normalizeOrganizationInput({
    name: readString(formData, 'name'),
    segment: readString(formData, 'segment'),
    city: readString(formData, 'city'),
    description: readString(formData, 'description'),
  });
  const fieldErrors: FieldErrors<BrandBrainField> = { ...validateOrganizationInput(organization) };

  const hexes = readStrings(formData, 'color_hex');
  const colorNames = readStrings(formData, 'color_name');

  const result = brandProfileSchema.safeParse({
    toneOfVoice: readString(formData, 'tone_of_voice'),
    audience: readString(formData, 'audience'),
    context: readString(formData, 'brand_context'),
    logoUrl: readString(formData, 'logo_url'),
    persona: {
      name: readString(formData, 'persona_name'),
      description: readString(formData, 'persona_description'),
      pains: readStrings(formData, 'persona_pains'),
      desires: readStrings(formData, 'persona_desires'),
    },
    objectives: readStrings(formData, 'objectives'),
    differentials: readStrings(formData, 'differentials'),
    forbiddenWords: readStrings(formData, 'forbidden_words'),
    colors: hexes.map((hex, i) => ({ hex, name: colorNames[i] ?? '' })),
  });

  if (hexes.length !== colorNames.length) fieldErrors.colors = 'Cores inválidas.';

  if (!result.success) {
    for (const issue of result.error.issues) {
      const [head, sub] = issue.path;
      const field = PROFILE_PATH_TO_FIELD[head === 'persona' ? `persona.${String(sub)}` : String(head)];
      if (field && !fieldErrors[field]) fieldErrors[field] = issue.message;
    }
  }

  if (!result.success || Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, organization, profile: result.data };
}

// -----------------------------------------------------------------------------
// Services
// -----------------------------------------------------------------------------

export type ServiceField = 'id' | 'name' | 'description' | 'price' | 'active';

/** Largest value numeric(12, 2) holds. */
export const MAX_PRICE = 9_999_999_999.99;

/**
 * Parses a price typed by the user: "1500", "1500.5", "1.500,00", "R$ 99,90".
 * Returns null for an empty value (price not applicable) and undefined when invalid
 * (negative, not a number, more than 2 decimals, above MAX_PRICE).
 */
export function parsePrice(raw: string): number | null | undefined {
  let value = raw.trim().replace(/^R\$/i, '').replace(/\s/g, '');
  if (!value) return null;
  if (value.includes(',')) {
    // pt-BR: "." groups thousands, "," is the decimal separator.
    value = value.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(value)) {
    // "1.500" is fifteen hundred in pt-BR, not 1.5.
    value = value.replace(/\./g, '');
  }
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) return undefined;
  return Number(value);
}

const serviceIdSchema = z.uuid('Serviço inválido.');

export const serviceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Informe o nome do serviço.')
    .max(BRAND_LIMITS.serviceName, tooLong(BRAND_LIMITS.serviceName))
    .transform((name) => name.replace(/\s+/g, ' ')),
  description: optionalText(BRAND_LIMITS.serviceDescription),
  price: z.string().transform((raw, ctx) => {
    const price = parsePrice(raw);
    if (price === undefined) {
      ctx.addIssue({ code: 'custom', message: 'Preço inválido. Use apenas números, ex.: 1500 ou 1.500,00.' });
      return z.NEVER;
    }
    return price;
  }),
  active: z.boolean(),
});

type Parsed<T> = { ok: true; data: T } | { ok: false; fieldErrors: FieldErrors<ServiceField> };

function serviceErrors(error: z.ZodError): FieldErrors<ServiceField> {
  const fieldErrors: FieldErrors<ServiceField> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0]) as ServiceField;
    if (!fieldErrors[field]) fieldErrors[field] = issue.message;
  }
  return fieldErrors;
}

function parseId(formData: FormData): Parsed<string> {
  const id = serviceIdSchema.safeParse(readString(formData, 'id'));
  return id.success ? { ok: true, data: id.data } : { ok: false, fieldErrors: { id: 'Serviço inválido.' } };
}

/** Create (withId: false) or edit (withId: true) form. `active` is a checkbox. */
export function parseServiceForm(
  formData: FormData,
  { withId }: { withId: boolean },
): Parsed<{ id: string | null; input: ServiceInput }> {
  const id = withId ? parseId(formData) : null;
  if (id && !id.ok) return id;

  const result = serviceSchema.safeParse({
    name: readString(formData, 'name'),
    description: readString(formData, 'description'),
    price: readString(formData, 'price'),
    active: formData.get('active') === 'on',
  });
  if (!result.success) return { ok: false, fieldErrors: serviceErrors(result.error) };
  return { ok: true, data: { id: id?.data ?? null, input: result.data } };
}

/** Activate/deactivate form: `id` + target `active` ("true" | "false"). */
export function parseServiceStatusForm(formData: FormData): Parsed<{ id: string; active: boolean }> {
  const id = parseId(formData);
  if (!id.ok) return id;
  const active = readString(formData, 'active');
  if (active !== 'true' && active !== 'false') return { ok: false, fieldErrors: { active: 'Valor inválido.' } };
  return { ok: true, data: { id: id.data, active: active === 'true' } };
}

export function parseServiceIdForm(formData: FormData): Parsed<string> {
  return parseId(formData);
}

// -----------------------------------------------------------------------------
// Services approved from an AI suggestion ("Preencher com IA")
// -----------------------------------------------------------------------------

/** Most services created by one approval. */
export const MAX_SUGGESTED_SERVICES = 20;

export type SuggestedServicesResult =
  | { ok: true; data: ServiceInput[] }
  | { ok: false; error: string; fieldErrors: Record<string, string> };

/**
 * Parallel `service_name` / `service_description` / `service_price` fields,
 * one entry per suggested service; `service_include` lists the indexes the
 * user kept. Each kept service passes the same schema as the manual form.
 * Field errors are keyed `service_<index>_<field>`.
 */
export function parseSuggestedServicesForm(formData: FormData): SuggestedServicesResult {
  const names = readStrings(formData, 'service_name');
  const descriptions = readStrings(formData, 'service_description');
  const prices = readStrings(formData, 'service_price');
  if (names.length !== descriptions.length || names.length !== prices.length || names.length > MAX_SUGGESTED_SERVICES) {
    return { ok: false, error: 'Serviços inválidos.', fieldErrors: {} };
  }

  const included = new Set<number>();
  for (const raw of readStrings(formData, 'service_include')) {
    const index = Number(raw);
    if (!Number.isInteger(index) || index < 0 || index >= names.length) {
      return { ok: false, error: 'Serviços inválidos.', fieldErrors: {} };
    }
    included.add(index);
  }

  const data: ServiceInput[] = [];
  const fieldErrors: Record<string, string> = {};
  for (const index of [...included].sort((a, b) => a - b)) {
    const result = serviceSchema.safeParse({
      name: names[index],
      description: descriptions[index],
      price: prices[index],
      active: true,
    });
    if (result.success) {
      data.push(result.data);
    } else {
      for (const [field, message] of Object.entries(serviceErrors(result.error))) {
        fieldErrors[`service_${index}_${field}`] ??= message;
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) return { ok: false, error: 'Revise os serviços destacados.', fieldErrors };
  return { ok: true, data };
}
