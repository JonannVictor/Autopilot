'use server';

// Brand Brain writes. Server Actions are reachable by direct POST, so each one
// re-does, in order: session → current organization → role → validation →
// write. The organization always comes from the server-side membership
// resolution, never from the form; RLS (owner/admin) is the final check.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import {
  createService,
  deleteService,
  listServices,
  RecordNotWritableError,
  setServiceActive,
  updateBrandProfile,
  updateService,
} from '@/lib/brand/repository';
import {
  parseBrandBrainForm,
  parseServiceForm,
  parseServiceIdForm,
  parseServiceStatusForm,
  parseSuggestedServicesForm,
  type BrandBrainField,
  type ServiceField,
} from '@/lib/brand/validation';
import { getCurrentOrganization } from '@/lib/organization/current';
import { OrganizationNotWritableError, updateOrganizationDetails } from '@/lib/organization/repository';
import { canEditBrand } from '@/lib/organization/roles';
import { createClient } from '@/lib/supabase/server';

const FORBIDDEN = 'Somente proprietários e administradores podem alterar o Brand Brain.';
const NOT_WRITABLE = 'Não foi possível salvar: o registro não existe ou você não tem permissão para alterá-lo.';
const FAILED = 'Não foi possível salvar agora. Tente novamente.';
const INVALID = 'Revise os campos destacados.';

type Editor = { organizationId: string; supabase: Awaited<ReturnType<typeof createClient>> };

/** Session (redirects to /login when missing) → current organization → owner/admin. */
async function authorizeBrandEditor(): Promise<{ editor: Editor } | { error: string }> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!canEditBrand(current.role)) return { error: FORBIDDEN };
  return { editor: { organizationId: current.organization.id, supabase: await createClient() } };
}

function writeError(scope: string, error: unknown): string {
  if (error instanceof RecordNotWritableError || error instanceof OrganizationNotWritableError) return NOT_WRITABLE;
  const code = (error as { code?: string } | null)?.code;
  if (code === '42501') return FORBIDDEN;
  // CHECK violation: only reachable if app and database limits drift apart.
  if (code === '23514') return 'Algum valor excede os limites permitidos. Revise os campos.';
  console.error(`[brand] ${scope} failed`, error);
  return FAILED;
}

export async function saveBrandBrain(
  _prev: FormState<BrandBrainField>,
  formData: FormData,
): Promise<FormState<BrandBrainField>> {
  const auth = await authorizeBrandEditor();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.editor;

  const parsed = parseBrandBrainForm(formData);
  if (!parsed.ok) return { error: INVALID, fieldErrors: parsed.fieldErrors };

  try {
    await updateOrganizationDetails(supabase, organizationId, parsed.organization);
    await updateBrandProfile(supabase, organizationId, parsed.profile);
  } catch (error) {
    return { error: writeError('save brand brain', error) };
  }

  refresh();
  return { message: 'Brand Brain salvo.' };
}

/**
 * "Aprovar e salvar" of the AI suggestion. The browser sends what the user
 * reviewed and edited — untrusted like any form — so it goes through exactly
 * the manual Brand Brain validation (plus the service schema for each kept
 * service) and the same guards. Services whose name already exists are not
 * duplicated. Nothing from the analysis is saved before this action runs.
 */
export async function approveBrandSuggestion(_prev: FormState, formData: FormData): Promise<FormState> {
  const auth = await authorizeBrandEditor();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.editor;

  const parsed = parseBrandBrainForm(formData);
  const services = parseSuggestedServicesForm(formData);
  if (!parsed.ok || !services.ok) {
    return {
      error: parsed.ok && !services.ok ? services.error : INVALID,
      fieldErrors: { ...(parsed.ok ? {} : parsed.fieldErrors), ...(services.ok ? {} : services.fieldErrors) },
    };
  }

  let created = 0;
  try {
    await updateOrganizationDetails(supabase, organizationId, parsed.organization);
    await updateBrandProfile(supabase, organizationId, parsed.profile);

    const known = new Set(
      (await listServices(supabase, organizationId)).map((service) => service.name.toLocaleLowerCase('pt-BR')),
    );
    for (const service of services.data) {
      const key = service.name.toLocaleLowerCase('pt-BR');
      if (known.has(key)) continue;
      await createService(supabase, organizationId, service);
      known.add(key);
      created++;
    }
  } catch (error) {
    return { error: writeError('approve brand suggestion', error) };
  }

  refresh();
  const servicesNote = created === 0 ? '' : created === 1 ? ' 1 serviço adicionado.' : ` ${created} serviços adicionados.`;
  return { message: `Brand Brain salvo.${servicesNote}` };
}

export async function createServiceAction(
  _prev: FormState<ServiceField>,
  formData: FormData,
): Promise<FormState<ServiceField>> {
  const auth = await authorizeBrandEditor();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.editor;

  const parsed = parseServiceForm(formData, { withId: false });
  if (!parsed.ok) return { error: INVALID, fieldErrors: parsed.fieldErrors };

  try {
    await createService(supabase, organizationId, parsed.data.input);
  } catch (error) {
    return { error: writeError('create service', error) };
  }

  refresh();
  return { message: 'Serviço criado.' };
}

export async function updateServiceAction(
  _prev: FormState<ServiceField>,
  formData: FormData,
): Promise<FormState<ServiceField>> {
  const auth = await authorizeBrandEditor();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.editor;

  const parsed = parseServiceForm(formData, { withId: true });
  if (!parsed.ok) return { error: INVALID, fieldErrors: parsed.fieldErrors };

  try {
    await updateService(supabase, organizationId, parsed.data.id!, parsed.data.input);
  } catch (error) {
    return { error: writeError('update service', error) };
  }

  refresh();
  return { message: 'Serviço atualizado.' };
}

export async function setServiceActiveAction(
  _prev: FormState<ServiceField>,
  formData: FormData,
): Promise<FormState<ServiceField>> {
  const auth = await authorizeBrandEditor();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.editor;

  const parsed = parseServiceStatusForm(formData);
  if (!parsed.ok) return { error: parsed.fieldErrors.id ?? parsed.fieldErrors.active ?? INVALID };

  try {
    await setServiceActive(supabase, organizationId, parsed.data.id, parsed.data.active);
  } catch (error) {
    return { error: writeError('toggle service', error) };
  }

  refresh();
  return { message: parsed.data.active ? 'Serviço ativado.' : 'Serviço desativado.' };
}

export async function deleteServiceAction(
  _prev: FormState<ServiceField>,
  formData: FormData,
): Promise<FormState<ServiceField>> {
  const auth = await authorizeBrandEditor();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.editor;

  const parsed = parseServiceIdForm(formData);
  if (!parsed.ok) return { error: parsed.fieldErrors.id ?? INVALID };

  try {
    await deleteService(supabase, organizationId, parsed.data);
  } catch (error) {
    return { error: writeError('delete service', error) };
  }

  refresh();
  return { message: 'Serviço excluído.' };
}
