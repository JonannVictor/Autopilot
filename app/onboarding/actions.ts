'use server';

import { redirect } from 'next/navigation';
import type { FormState } from '@/lib/auth/form-state';
import { requireUser } from '@/lib/auth/session';
import { readString } from '@/lib/auth/validation';
import { setCurrentOrganizationCookie } from '@/lib/organization/current';
import { createOrganization, OrganizationLimitError } from '@/lib/organization/repository';
import {
  normalizeOrganizationInput,
  validateOrganizationInput,
  type OrganizationFormField,
} from '@/lib/organization/validation';
import { createClient } from '@/lib/supabase/server';

export async function createFirstOrganization(_prev: FormState<OrganizationFormField>, formData: FormData): Promise<FormState<OrganizationFormField>> {
  // Never trust the page that rendered the form: re-check the session here.
  await requireUser('/onboarding');

  const values = normalizeOrganizationInput({
    name: readString(formData, 'name'),
    segment: readString(formData, 'segment'),
    city: readString(formData, 'city'),
    description: readString(formData, 'description'),
  });
  const fieldErrors = validateOrganizationInput(values);
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors, values };

  const supabase = await createClient();
  let organizationId: string;
  try {
    // The RPC runs as the signed-in user and makes them the owner.
    const organization = await createOrganization(supabase, values);
    organizationId = organization.id;
  } catch (error) {
    if (error instanceof OrganizationLimitError) {
      return {
        error: 'Sua conta já possui uma organização. Por enquanto, cada usuário pode criar apenas uma.',
        values,
      };
    }
    console.error('[onboarding] create_organization failed', error);
    return { error: 'Não foi possível criar a organização agora. Tente novamente.', values };
  }

  await setCurrentOrganizationCookie(organizationId);
  redirect('/dashboard');
}
