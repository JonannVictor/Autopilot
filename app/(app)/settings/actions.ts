'use server';

// Settings writes. Server Actions are reachable by direct POST, so the action
// re-does, in order: session → current organization → role → validation →
// write. The organization comes from the server-side membership, never from
// the form. RLS (owner/admin, migration 0004) and the CHECK of migration 0014
// are the final check.

import { createClient as createStatelessClient } from '@supabase/supabase-js';
import { refresh } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { deleteAccount } from '@/lib/account/deletion';
import type { FormState } from '@/lib/auth/form-state';
import { requireUser } from '@/lib/auth/session';
import { readString } from '@/lib/auth/validation';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { CURRENT_ORG_COOKIE, getCurrentOrganization } from '@/lib/organization/current';
import { canManageSettings } from '@/lib/organization/roles';
import { isValidTimeZone } from '@/lib/scheduler/validation';
import { updatePostingFrequency, updateTimeZone } from '@/lib/settings/repository';
import { parseSettingsForm, type SettingsField } from '@/lib/settings/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { getSupabaseEnv } from '@/lib/supabase/env';
import { createClient } from '@/lib/supabase/server';

const FORBIDDEN = 'Somente proprietários e administradores podem alterar as configurações.';

export async function saveSettingsAction(_prev: FormState<SettingsField>, formData: FormData): Promise<FormState<SettingsField>> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!canManageSettings(current.role)) return { error: FORBIDDEN };

  const parsed = parseSettingsForm(formData);
  if (!parsed.ok) return { error: parsed.fieldErrors.total ?? 'Revise os campos destacados.', fieldErrors: parsed.fieldErrors };

  try {
    await updatePostingFrequency(await createClient(), current.organization.id, parsed.data);
  } catch (error) {
    if (error instanceof RecordNotWritableError) return { error: FORBIDDEN };
    const code = (error as { code?: string } | null)?.code;
    if (code === '42501') return { error: FORBIDDEN };
    // CHECK of migration 0014: only reachable if app and database limits drift apart.
    if (code === '23514') return { error: 'Os valores excedem os limites permitidos.' };
    console.error('[settings] save failed', error);
    return { error: 'Não foi possível salvar agora. Tente novamente.' };
  }

  refresh();
  return { message: 'Configurações salvas. A próxima geração de conteúdos já usa esta frequência.' };
}

/** Saves the organization's time zone (schedules are shown and typed in it). */
export async function saveTimeZoneAction(_prev: FormState<'timezone'>, formData: FormData): Promise<FormState<'timezone'>> {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' };
  if (!canManageSettings(current.role)) return { error: FORBIDDEN };

  const timeZone = readString(formData, 'timezone');
  if (!isValidTimeZone(timeZone)) return { error: 'Escolha um fuso horário da lista.', fieldErrors: { timezone: 'Fuso horário inválido.' } };

  try {
    await updateTimeZone(await createClient(), current.organization.id, timeZone);
  } catch (error) {
    if (error instanceof RecordNotWritableError) return { error: FORBIDDEN };
    const code = (error as { code?: string } | null)?.code;
    if (code === '42501') return { error: FORBIDDEN };
    if (code === '23514') return { error: 'Escolha um fuso horário da lista.', fieldErrors: { timezone: 'Fuso horário inválido.' } };
    console.error('[settings] time zone save failed', error);
    return { error: 'Não foi possível salvar agora. Tente novamente.' };
  }

  refresh();
  return { message: 'Fuso horário salvo. Horários agendados passam a ser mostrados nele.' };
}

/**
 * Deletes the signed-in user's account. The current password is required
 * (checked with a throwaway client, so the browser session is untouched);
 * then deleteAccount() removes the organizations the user solely owns and the
 * auth user. The user id always comes from the session, never from the form.
 */
export async function deleteAccountAction(_prev: FormState<'password'>, formData: FormData): Promise<FormState<'password'>> {
  const user = await requireUser('/settings');
  const password = readString(formData, 'password');
  if (!password) return { fieldErrors: { password: 'Informe sua senha para confirmar.' } };
  if (!user.email) return { error: 'Não foi possível confirmar sua identidade. Entre novamente e tente de novo.' };

  const admin = createAdminClient();
  if (!admin) {
    console.error('[account] delete unavailable: SUPABASE_SECRET_KEY is not set');
    return { error: 'A exclusão de conta está indisponível no momento. Tente novamente mais tarde.' };
  }

  const { url, publishableKey } = getSupabaseEnv();
  const verifier = createStatelessClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: check, error: checkError } = await verifier.auth.signInWithPassword({ email: user.email, password });
  if (checkError || check.user?.id !== user.id) {
    if (checkError?.code === 'invalid_credentials') return { fieldErrors: { password: 'Senha incorreta.' } };
    if (checkError?.status === 429) return { error: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente de novo.' };
    console.error('[account] password check failed', checkError?.code, checkError?.message);
    return { error: 'Não foi possível confirmar sua senha agora. Tente novamente.' };
  }

  const supabase = await createClient();
  try {
    await deleteAccount(supabase, admin, user.id);
  } catch (error) {
    console.error('[account] delete failed', error);
    return { error: 'Não foi possível excluir a conta agora. Tente novamente em instantes.' };
  }

  // The user no longer exists: drop this browser's session cookies.
  await supabase.auth.signOut({ scope: 'local' });
  (await cookies()).delete(CURRENT_ORG_COOKIE);
  redirect('/login?notice=account_deleted');
}
