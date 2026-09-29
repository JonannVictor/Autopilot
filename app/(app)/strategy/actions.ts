'use server';

// Strategy draft writes. Server Actions are reachable by direct POST, so each
// one re-does, in order: session → current organization → role → validation →
// write. The organization always comes from the server-side membership, never
// from the form; the strategy id from the form is only used together with it.
// RLS (owner/admin) and the lifecycle trigger (migration 0013) are the final check.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { listServices, RecordNotWritableError } from '@/lib/brand/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canManageStrategy } from '@/lib/organization/roles';
import { activateStrategy, discardStrategyDraft, updateStrategyDraft } from '@/lib/strategy/repository';
import { parseStrategyDraftForm, parseStrategyIdForm, type StrategyField } from '@/lib/strategy/validation';
import { createClient } from '@/lib/supabase/server';

const FORBIDDEN = 'Somente proprietários e administradores podem alterar a estratégia.';
const GONE = 'Este rascunho não está mais disponível (já foi ativado ou descartado). Recarregue a página.';
const FAILED = 'Não foi possível salvar agora. Tente novamente.';
const INVALID = 'Revise os campos destacados.';

type Manager = { organizationId: string; supabase: Awaited<ReturnType<typeof createClient>> };

/** Session (redirects to /login when missing) → current organization → owner/admin. */
async function authorizeStrategyManager(): Promise<{ manager: Manager } | { error: string }> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!canManageStrategy(current.role)) return { error: FORBIDDEN };
  return { manager: { organizationId: current.organization.id, supabase: await createClient() } };
}

function writeError(scope: string, error: unknown): string {
  if (error instanceof RecordNotWritableError) return GONE;
  const code = (error as { code?: string } | null)?.code;
  if (code === '42501') return FORBIDDEN;
  // Lifecycle trigger or CHECK: only reachable if app and database rules drift apart.
  if (code === '23514') return 'A estratégia não pôde ser salva: algum valor excede os limites ou ela não é mais um rascunho.';
  // Another strategy became active at the same time (one active per organization).
  if (code === '23505') return 'Outra estratégia foi ativada ao mesmo tempo. Recarregue a página.';
  console.error(`[strategy] ${scope} failed`, error);
  return FAILED;
}

/**
 * Saves the reviewed draft; with intent "activate", also makes it the active
 * strategy (the previous one is archived). The edits are saved first, so what
 * becomes active is exactly what the user reviewed.
 */
export async function saveStrategyDraftAction(
  _prev: FormState<StrategyField>,
  formData: FormData,
): Promise<FormState<StrategyField>> {
  const auth = await authorizeStrategyManager();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.manager;
  const activate = formData.get('intent') === 'activate';

  let activeServices: string[];
  try {
    activeServices = (await listServices(supabase, organizationId, { activeOnly: true })).map((service) => service.name);
  } catch (error) {
    return { error: writeError('load services', error) };
  }

  const parsed = parseStrategyDraftForm(formData, { activeServices });
  if (!parsed.ok) return { error: parsed.fieldErrors.id ?? INVALID, fieldErrors: parsed.fieldErrors };

  try {
    await updateStrategyDraft(supabase, organizationId, parsed.data.id, parsed.data.edit);
    if (activate) await activateStrategy(supabase, organizationId, parsed.data.id);
  } catch (error) {
    return { error: writeError(activate ? 'activate draft' : 'save draft', error) };
  }

  refresh();
  return { message: activate ? 'Estratégia ativada. O Autopilot passa a seguir esta versão.' : 'Rascunho salvo.' };
}

export async function discardStrategyDraftAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const auth = await authorizeStrategyManager();
  if ('error' in auth) return { error: auth.error };
  const { organizationId, supabase } = auth.manager;

  const id = parseStrategyIdForm(formData);
  if (!id.ok) return { error: id.fieldErrors.id };

  try {
    await discardStrategyDraft(supabase, organizationId, id.data);
  } catch (error) {
    return { error: writeError('discard draft', error) };
  }

  refresh();
  return { message: 'Rascunho descartado.' };
}
