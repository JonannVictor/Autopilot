'use server';

// Content review writes: edit/delete drafts (every member), approve a draft
// and reopen approved content for review (owner/admin). Server Actions are
// reachable by direct POST, so each one re-does, in order: session → current
// organization → role → load the content of THIS organization → validation →
// write. The organization comes from the server-side membership, never from
// the form; the content id from the form is only used together with it, and
// no status/approval field is ever read from the form. RLS (0007), the
// lifecycle trigger (0015), the frozen-content trigger (0016) and the
// published-content trigger (0019: published content is not reopened) are
// the final check.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { listServices, RecordNotWritableError } from '@/lib/brand/repository';
import { CONTENT_FORMATS, type ContentFormat } from '@/lib/content/constants';
import { approveContent, deleteContentDraft, getContentItem, reopenContent, updateContentDraft } from '@/lib/content/repository';
import {
  APPROVED_NOT_DELETABLE_MESSAGE,
  approvalBlockers,
  canDeleteContent,
  isApprovedDeleteError,
  isPublishedReopenError,
  PUBLISHED_NOT_REOPENABLE_MESSAGE,
} from '@/lib/content/review';
import { parseApprovalForm, parseContentEditForm, parseContentIdForm, type ContentField } from '@/lib/content/validation';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canApproveContent, canWorkOnContentDrafts } from '@/lib/organization/roles';
import type { OrgRole } from '@/types/domain';
import { localDate } from '@/lib/strategy/engine';
import { getActiveStrategy } from '@/lib/strategy/repository';
import { removeContentCreativeFiles } from '@/lib/creative/storage';
import { hasPublishedPublication } from '@/lib/publishing/repository';
import { canArchivePublishedContent, restoredArchivedContentStatus } from '@/lib/content/archive';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';

const FORBIDDEN = 'Você não tem permissão para alterar conteúdos.';
const GONE = 'Este conteúdo não é mais um rascunho desta organização (foi excluído ou mudou de status). Recarregue a página.';
const FAILED = 'Não foi possível salvar agora. Tente novamente.';
const FORBIDDEN_APPROVAL = 'Somente proprietários e administradores podem aprovar ou reabrir conteúdos.';
const CHANGED =
  'Este conteúdo mudou desde que você abriu a página (foi editado, regenerado, movido ou já aprovado). Revise a versão atual antes de aprovar.';
const NOT_APPROVED = 'Este conteúdo não está aprovado nesta organização (já foi reaberto ou excluído). Recarregue a página.';

type Worker = { organizationId: string; supabase: Awaited<ReturnType<typeof createClient>> };

async function authorize(allowed: (role: OrgRole) => boolean = canWorkOnContentDrafts, forbidden = FORBIDDEN): Promise<{ worker: Worker } | { error: string }> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!allowed(current.role)) return { error: forbidden };
  return { worker: { organizationId: current.organization.id, supabase: await createClient() } };
}

function writeError(scope: string, error: unknown): string {
  if (error instanceof RecordNotWritableError) return GONE;
  if (isApprovedDeleteError(error)) return APPROVED_NOT_DELETABLE_MESSAGE;
  const code = (error as { code?: string } | null)?.code;
  if (code === '42501') return FORBIDDEN;
  // CHECK or lifecycle trigger: only reachable if app and database rules drift apart.
  if (code === '23514') return 'O conteúdo não pôde ser salvo: ele está aprovado ou algum valor excede os limites permitidos.';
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

  let options: { format: ContentFormat; pillars: string[]; serviceIds: string[]; dateBounds: { today: string; current: string | null } };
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
    options = {
      format: item.format as ContentFormat,
      pillars: [...pillars],
      serviceIds: [...serviceIds],
      dateBounds: { today: localDate(new Date()), current: item.plannedDate },
    };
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
    const item = await getContentItem(supabase, organizationId, id.data);
    if (!item) return { error: GONE };
    if (!canDeleteContent(item.status)) return { error: APPROVED_NOT_DELETABLE_MESSAGE };
    await deleteContentDraft(supabase, organizationId, id.data);
  } catch (error) {
    return { error: writeError('delete draft', error) };
  }
  // Its creatives went with it (cascade); their files are removed by the backend (best effort).
  const admin = createAdminClient();
  if (admin) await removeContentCreativeFiles(admin, organizationId, id.data);

  refresh();
  return { message: 'Rascunho excluído.' };
}

export async function approveContentAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const auth = await authorize(canApproveContent, FORBIDDEN_APPROVAL);
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.worker;

  const parsed = parseApprovalForm(formData);
  if (!parsed.ok) return { error: parsed.fieldErrors.id };

  try {
    const item = await getContentItem(supabase, organizationId, parsed.data.id);
    if (!item || item.status !== 'draft') return { error: item ? CHANGED : GONE };
    // Same string the page rendered (microsecond precision): any change since then shows here.
    if (item.updatedAt !== parsed.data.expectedUpdatedAt) return { error: CHANGED };
    const blockers = approvalBlockers(item);
    if (blockers.length > 0) return { error: `Ainda não dá para aprovar: ${blockers.join(' ')}` };
    // updated_at is compared again in the write: a change between the read and the write is not approved either.
    await approveContent(supabase, organizationId, item.id, parsed.data.expectedUpdatedAt);
  } catch (error) {
    if (error instanceof RecordNotWritableError) return { error: CHANGED };
    return { error: writeError('approve', error) };
  }

  refresh();
  return { message: 'Conteúdo aprovado.' };
}

export async function reopenContentAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const auth = await authorize(canApproveContent, FORBIDDEN_APPROVAL);
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.worker;

  const id = parseContentIdForm(formData);
  if (!id.ok) return { error: id.fieldErrors.id };

  try {
    // Published content is final (the database refuses it too: migration 0019).
    if (await hasPublishedPublication(supabase, organizationId, id.data)) return { error: PUBLISHED_NOT_REOPENABLE_MESSAGE };
    await reopenContent(supabase, organizationId, id.data);
  } catch (error) {
    if (error instanceof RecordNotWritableError) return { error: NOT_APPROVED };
    if (isPublishedReopenError(error)) return { error: PUBLISHED_NOT_REOPENABLE_MESSAGE };
    return { error: writeError('reopen', error) };
  }

  refresh();
  return { message: 'Conteúdo reaberto para revisão.' };
}


/**
 * Archiving is an organization-scoped list operation, not a publication
 * mutation. Only a published item can be archived; the publication record
 * and the approved content itself remain final and unchanged.
 */
export async function archivePublishedContentAction(formData: FormData): Promise<FormState> {
  const auth = await authorize(canApproveContent, FORBIDDEN_APPROVAL);
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.worker;
  const parsed = parseContentIdForm(formData);
  if (!parsed.ok) return { error: parsed.fieldErrors.id };

  try {
    const item = await getContentItem(supabase, organizationId, parsed.data);
    if (!item || !canArchivePublishedContent(item.status, await hasPublishedPublication(supabase, organizationId, parsed.data))) return { error: GONE };

    const { data, error } = await supabase
      .from('content_items')
      .update({ status: 'archived' })
      .eq('id', parsed.data)
      .eq('organization_id', organizationId)
      .in('status', ['approved', 'scheduled'])
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) return { error: GONE };
  } catch (error) {
    return { error: writeError('archive published content', error) };
  }

  refresh();
  return { message: 'Publicação arquivada.' };
}

/** Reverses only the archive flag. It never reopens the content for review. */
export async function unarchivePublishedContentAction(formData: FormData): Promise<FormState> {
  const auth = await authorize(canApproveContent, FORBIDDEN_APPROVAL);
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.worker;
  const parsed = parseContentIdForm(formData);
  if (!parsed.ok) return { error: parsed.fieldErrors.id };

  try {
    const item = await getContentItem(supabase, organizationId, parsed.data);
    if (!item || item.status !== 'archived') return { error: GONE };
    if (!(await hasPublishedPublication(supabase, organizationId, parsed.data))) return { error: GONE };

    const { data, error } = await supabase
      .from('content_items')
      .update({ status: restoredArchivedContentStatus(item.status) ?? 'approved' })
      .eq('id', parsed.data)
      .eq('organization_id', organizationId)
      .eq('status', 'archived')
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) return { error: GONE };
  } catch (error) {
    return { error: writeError('unarchive published content', error) };
  }

  refresh();
  return { message: 'Publicação desarquivada.' };
}
