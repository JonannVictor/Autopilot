import { compact, type FieldErrors } from '@/lib/auth/validation';

export type OrganizationFormInput = {
  name: string;
  segment: string;
  city: string;
  description: string;
};

export type OrganizationFormField = keyof OrganizationFormInput;

const LIMITS: Record<OrganizationFormField, number> = {
  name: 120,
  segment: 120,
  city: 120,
  description: 1000,
};

export function normalizeOrganizationInput(input: OrganizationFormInput): OrganizationFormInput {
  return {
    name: input.name.trim().replace(/\s+/g, ' '),
    segment: input.segment.trim(),
    city: input.city.trim(),
    description: input.description.trim(),
  };
}

/** Validates the onboarding form (already normalized). */
export function validateOrganizationInput(input: OrganizationFormInput): FieldErrors<OrganizationFormField> {
  const errors: FieldErrors<OrganizationFormField> = {};

  if (input.name.length < 2) errors.name = 'Informe o nome da empresa (mínimo 2 caracteres).';
  if (!input.segment) errors.segment = 'Informe o segmento.';
  if (!input.city) errors.city = 'Informe a cidade.';
  if (!input.description) errors.description = 'Descreva brevemente a empresa.';

  for (const field of Object.keys(LIMITS) as OrganizationFormField[]) {
    if (!errors[field] && input[field].length > LIMITS[field]) {
      errors[field] = `Máximo de ${LIMITS[field]} caracteres.`;
    }
  }

  return compact(errors);
}
