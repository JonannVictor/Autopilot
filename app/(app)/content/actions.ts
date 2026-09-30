'use server';

// Content draft writes. Server Actions are reachable by direct POST, so each
// one re-does, in order: session → current organization → role → load the
// draft of THIS organization → validation → write. The organization comes from
// the server-side membership, never from the form; the content id from the
// form is only used together with it. Only drafts are written. RLS (0007) and
// the lifecycle trigger (0015) are the final check.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { listServices, RecordNotWritableError } from '@/lib/brand/repository';
import { CONTENT_FORMATS, type ContentFormat } from '@/lib/content/constants';
import { deleteContentDraft, getContentItem, updateContentDraft } from '@/lib/content/repository';
import { parseContentEditForm, parseContentIdForm, type ContentField } from '@/lib/content/validation';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canWorkOnContentDrafts } from '@/lib/organization/roles';
import { getActiveStrategy } from '@/lib/strategy/repository';
import { createClient } from '@/lib/supabase/server';

const FORBIDDEN = 'Você não tem permissão para alterar conteúdos.';
const GONE = 'Este conteúdo não é mais um rascunho desta organização (foi excluído ou mudou de status). Recarregue a página.';
const FAILED = 'Não foi possível salvar agora. Tente novamente.';

type Worker = { organizationId: string; supabase: Awaited<ReturnType<typeof createClient>> };

async function authorize(): Promise<{ worker: Worker } | { error: string }> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!canWorkOnContentDrafts(current.role)) return { error: FORBIDDEN };
  return { worker: { organizationId: current.organization.id, supabase: await createClient() } };
}

function writeError(scope: string, error: unknown): string {
  if (error instanceof RecordNotWritableError) return GONE;
  const code = (error as { code?: string } | null)?.code;
  if (code === '42501') return FORBIDDEN;
  // CHECK or lifecycle trigger: only reachable if app and database rules drift apart.
  if (code === '23514') return 'O conteúdo não pôde ser salvo: algum valor excede os limites permitidos.';
  // The linked service was deleted meanwhile (composite foreign key).
  if (code === '23503') return 'O serviço escolhido não existe mais. Recarregue a página.';
  console.error(`[content] ${scope} failed`, error);
  return FAILED;
}

export async function saveContentDraftAction(_prev: FormState<ContentField>, formData: FormData): Promise<FormState<ContentField>> {
  const auth = await authorize();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.worker;

  const id = parseContentIdForm(formData);
  if (!id.ok) return { error: id.fieldErrors.id };

  let options: { format: ContentFormat; pillars: string[]; serviceIds: string[] };
  try {
    const [item, strategy, services] = await Promise.all([
      getContentItem(supabase, organizationId, id.data),
      getActiveStrategy(supabase, organizationId),
      listServices(supabase, organizationId, { activeOnly: true }),
    ]);
    if (!item || item.status !== 'draft' || !CONTENT_FORMATS.includes(item.format as ContentFormat)) return { error: GONE };
    const pillars = new Set(strategy?.pillars.map((pillar) => pillar.name) ?? []);
    if (item.pillar) pillars.add(item.pillar);
    const serviceIds = new Set(services.map((service) => service.id));
    if (item.serviceId) serviceIds.add(item.serviceId);
    options = { format: item.format as ContentFormat, pillars: [...pillars], serviceIds: [...serviceIds] };
  } catch (error) {
    return { error: writeError('load draft', error) };
  }

  const parsed = parseContentEditForm(formData, options);
  if (!parsed.ok) return { error: parsed.fieldErrors.id ?? 'Revise os campos destacados.', fieldErrors: parsed.fieldErrors };

  try {
    await updateContentDraft(supabase, organizationId, parsed.data.id, parsed.data.edit, { format: options.format });
  } catch (error) {
    return { error: writeError('save draft', error) };
  }

  refresh();
  return { message: 'Rascunho salvo.' };
}

export async function deleteContentDraftAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const auth = await authorize();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.worker;

  const id = parseContentIdForm(formData);
  if (!id.ok) return { error: id.fieldErrors.id };

  try {
    await deleteContentDraft(supabase, organizationId, id.data);
  } catch (error) {
    return { error: writeError('delete draft', error) };
  }

  refresh();
  return { message: 'Rascunho excluído.' };
}
