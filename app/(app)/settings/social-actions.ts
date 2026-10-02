'use server';

// Social account writes from /settings: "Verificar" and "Desconectar" (the
// connection itself is the OAuth flow of /api/social/instagram/*). Server
// Actions are reachable by direct POST, so each one re-does: session → current
// organization → owner/admin → configuration → write by the backend (users
// have no write grant on social_accounts and no access to the tokens). The
// organization comes from the server-side membership, never from the form.

import { refresh } from 'next/cache';
import type { FormState } from '@/lib/auth/form-state';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canManageSocialAccounts } from '@/lib/organization/roles';
import { publishingErrorMessage } from '@/lib/publishing/errors';
import { disconnectAccount, getSocialAccount } from '@/lib/publishing/repository';
import { getPublishingDeps } from '@/lib/publishing/server';
import { verifyAccount } from '@/lib/publishing/service';
import { createAdminClient } from '@/lib/supabase/admin';

const FORBIDDEN = 'Somente proprietários e administradores podem conectar ou desconectar contas.';

async function authorize() {
  const current = await getCurrentOrganization();
  if (!current) return { error: 'Crie ou selecione uma organização primeiro.' } as const;
  if (!canManageSocialAccounts(current.role)) return { error: FORBIDDEN } as const;
  const admin = createAdminClient();
  if (!admin) return { error: publishingErrorMessage('not_configured') } as const;
  return { organizationId: current.organization.id, admin } as const;
}

export async function verifyInstagramAction(): Promise<FormState> {
  const auth = await authorize();
  if ('error' in auth) return { error: auth.error };
  const deps = getPublishingDeps(auth.admin);
  if (!deps) return { error: publishingErrorMessage('not_configured') };

  try {
    const account = await getSocialAccount(auth.admin, auth.organizationId, 'instagram');
    if (!account || account.status === 'disconnected') return { error: publishingErrorMessage('account_disconnected') };
    const result = await verifyAccount(account, deps);
    refresh();
    if (!result.ok) return { error: publishingErrorMessage(result.code) };
    return { message: result.refreshed ? 'Conexão verificada e acesso renovado por mais 60 dias.' : 'Conexão verificada: a conta continua acessível.' };
  } catch (error) {
    console.error('[publishing] verify failed', error);
    return { error: 'Não foi possível verificar agora. Tente novamente.' };
  }
}

export async function disconnectInstagramAction(): Promise<FormState> {
  const auth = await authorize();
  if ('error' in auth) return { error: auth.error };

  try {
    const account = await disconnectAccount(auth.admin, auth.organizationId, 'instagram');
    if (account) console.info('[publishing] account', JSON.stringify({ event: 'disconnected', organizationId: auth.organizationId, platform: 'instagram' }));
  } catch (error) {
    console.error('[publishing] disconnect failed', error);
    return { error: 'Não foi possível desconectar agora. Tente novamente.' };
  }
  refresh();
  return { message: 'Instagram desconectado. O acesso guardado foi apagado.' };
}
