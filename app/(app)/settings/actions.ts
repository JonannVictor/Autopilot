'use server';

// Settings writes. Server Actions are reachable by direct POST, so the action
// re-does, in order: session → current organization → role → validation →
// write. The organization comes from the server-side membership, never from
// the form. RLS (owner/admin, migration 0004) and the CHECK of migration 0014
// are the final check.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { RecordNotWritableError } from '@/lib/brand/repository';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canManageSettings } from '@/lib/organization/roles';
import { updatePostingFrequency } from '@/lib/settings/repository';
import { parseSettingsForm, type SettingsField } from '@/lib/settings/validation';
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
