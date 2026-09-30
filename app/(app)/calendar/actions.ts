'use server';

// Calendar writes: moving a draft to another planned day. Reachable by direct
// POST, so it re-does, in order: session → current organization → role →
// load the content of THIS organization (must be a draft) → validate the new
// date on the server → write. The organization never comes from the form. The
// calendar never approves, schedules or publishes anything. RLS (0007) and the
// frozen-content trigger (0016) are the final check.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { getContentItem, rescheduleContentDraft } from '@/lib/content/repository';
import { parseContentIdForm, parseRescheduleForm } from '@/lib/content/validation';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canWorkOnContentDrafts } from '@/lib/organization/roles';
import { localDate } from '@/lib/strategy/engine';
import { createClient } from '@/lib/supabase/server';

const NOT_DRAFT = 'Só rascunhos desta organização podem mudar de data. Conteúdo aprovado precisa ser reaberto para revisão em Conteúdos.';

export async function rescheduleContentAction(_prev: FormState<'plannedDate'>, formData: FormData): Promise<FormState<'plannedDate'>> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!canWorkOnContentDrafts(current.role)) return { error: 'Você não tem permissão para alterar conteúdos.' };
  const organizationId = current.organization.id;
  const supabase = await createClient();

  const id = parseContentIdForm(formData);
  if (!id.ok) return { error: id.fieldErrors.id };

  try {
    const item = await getContentItem(supabase, organizationId, id.data);
    if (!item || item.status !== 'draft') return { error: NOT_DRAFT };

    const parsed = parseRescheduleForm(formData, { today: localDate(new Date()), current: item.plannedDate });
    if (!parsed.ok) return { error: parsed.fieldErrors.plannedDate ?? 'Data inválida.', fieldErrors: parsed.fieldErrors };

    await rescheduleContentDraft(supabase, organizationId, item.id, parsed.data.plannedDate);
  } catch (error) {
    if (error instanceof RecordNotWritableError) return { error: NOT_DRAFT };
    const code = (error as { code?: string } | null)?.code;
    if (code === '42501' || code === '23514') return { error: NOT_DRAFT };
    console.error('[calendar] reschedule failed', error);
    return { error: 'Não foi possível mudar a data agora. Tente novamente.' };
  }

  refresh();
  return { message: 'Data alterada.' };
}
