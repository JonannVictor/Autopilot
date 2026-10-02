'use server';

// Creative review writes: choose the current version (every member), approve
// the current version and withdraw that approval (owner/admin). Same order as
// the content actions: session → current organization → role → load the
// creative AND its content of THIS organization (as the user, RLS) → rules →
// write. Only the creative id comes from the form; the database (RLS + the
// trigger of migration 0018) is the final check — it also stamps who
// approved, and demotes the previous current version.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { readString } from '@/lib/auth/validation';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { getContentItem } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { approveCreative, chooseCreative, getCreative, reopenCreative } from '@/lib/creative/repository';
import type { Creative } from '@/lib/creative/types';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canApproveContent, canWorkOnContentDrafts } from '@/lib/organization/roles';
import { createClient } from '@/lib/supabase/server';
import type { OrgRole } from '@/types/domain';
import { z } from 'zod';

const FORBIDDEN = 'Você não tem permissão para alterar criativos.';
const FORBIDDEN_APPROVAL = 'Somente proprietários e administradores podem aprovar criativos ou retirar a aprovação.';
const GONE = 'Este criativo não está mais disponível nesta organização. Recarregue a página.';
const FAILED = 'Não foi possível salvar agora. Tente novamente.';

type Context = { organizationId: string; supabase: Awaited<ReturnType<typeof createClient>>; creative: Creative };

async function load(formData: FormData, allowed: (role: OrgRole) => boolean, forbidden: string): Promise<{ ctx: Context } | { error: string }> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!allowed(current.role)) return { error: forbidden };

  const id = z.uuid().safeParse(readString(formData, 'creative_id'));
  if (!id.success) return { error: 'Criativo inválido.' };

  const supabase = await createClient();
  const creative = await getCreative(supabase, current.organization.id, id.data);
  if (!creative) return { error: GONE };
  return { ctx: { organizationId: current.organization.id, supabase, creative } };
}

function writeError(scope: string, error: unknown): string {
  if (error instanceof RecordNotWritableError) return 'Este criativo mudou de estado (outra pessoa pode ter alterado). Recarregue a página.';
  const { code, hint } = (error ?? {}) as { code?: string; hint?: string };
  if (hint === 'creative_current_approved') return 'A versão atual está aprovada: só proprietários e administradores podem trocá-la.';
  if (code === '42501') return FORBIDDEN_APPROVAL;
  if (code === '23514') return 'Este criativo não pode mudar para esse estado. Recarregue a página.';
  console.error(`[creative] ${scope} failed`, error);
  return FAILED;
}

export async function chooseCreativeAction(_prev: FormState, formData: FormData): Promise<FormState> {
  let loaded;
  try {
    loaded = await load(formData, canWorkOnContentDrafts, FORBIDDEN);
  } catch (error) {
    return { error: writeError('load', error) };
  }
  if ('error' in loaded) return { error: loaded.error };
  const { organizationId, supabase, creative } = loaded.ctx;
  if (creative.isCurrent) return { message: `O criativo v${creative.version} já é o atual.` };
  if (creative.status !== 'ready') return { error: 'Só versões prontas podem virar a atual.' };

  try {
    await chooseCreative(supabase, organizationId, creative.id);
  } catch (error) {
    return { error: writeError('choose', error) };
  }
  refresh();
  return { message: `Criativo v${creative.version} definido como atual.` };
}

export async function approveCreativeAction(_prev: FormState, formData: FormData): Promise<FormState> {
  let loaded;
  try {
    loaded = await load(formData, canApproveContent, FORBIDDEN_APPROVAL);
  } catch (error) {
    return { error: writeError('load', error) };
  }
  if ('error' in loaded) return { error: loaded.error };
  const { organizationId, supabase, creative } = loaded.ctx;
  if (!creative.isCurrent || creative.status !== 'ready') return { error: 'Só a versão atual, pronta, pode ser aprovada. Recarregue a página.' };

  try {
    // The text on the image must be the content's current text.
    const item = await getContentItem(supabase, organizationId, creative.contentId);
    if (!item) return { error: GONE };
    if (creative.sourceFingerprint !== creativeFingerprint(item)) {
      return { error: 'O texto do conteúdo mudou depois deste criativo. Recomponha o criativo com o texto atual antes de aprovar.' };
    }
    await approveCreative(supabase, organizationId, creative.id);
  } catch (error) {
    return { error: writeError('approve', error) };
  }
  refresh();
  return { message: 'Criativo aprovado.' };
}

export async function reopenCreativeAction(_prev: FormState, formData: FormData): Promise<FormState> {
  let loaded;
  try {
    loaded = await load(formData, canApproveContent, FORBIDDEN_APPROVAL);
  } catch (error) {
    return { error: writeError('load', error) };
  }
  if ('error' in loaded) return { error: loaded.error };
  const { organizationId, supabase, creative } = loaded.ctx;

  try {
    await reopenCreative(supabase, organizationId, creative.id);
  } catch (error) {
    return { error: writeError('reopen', error) };
  }
  refresh();
  return { message: 'Aprovação do criativo retirada.' };
}
