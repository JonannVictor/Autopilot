import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { requireUser, type SessionUser } from '@/lib/auth/session';
import { createClient } from '@/lib/supabase/server';
import { resolveCurrentOrganization, type CurrentOrganization } from './repository';

/**
 * Remembers which organization the user is working in (for users with more
 * than one). It is only a preference: resolveCurrentOrganization() ignores it
 * unless the user is a member of that organization, so tampering with it can
 * never grant access to another tenant.
 */
export const CURRENT_ORG_COOKIE = 'autopilot_org';

export type CurrentContext = CurrentOrganization & { user: SessionUser };

/**
 * Current organization of the signed-in user, resolved server-side:
 * auth user (verified) → organization_members (RLS) → organization.
 * Returns null when the user has no organization yet. Memoized per request.
 */
export const getCurrentOrganization = cache(async (): Promise<CurrentContext | null> => {
  const user = await requireUser();
  const supabase = await createClient();
  const preferred = (await cookies()).get(CURRENT_ORG_COOKIE)?.value ?? null;

  const current = await resolveCurrentOrganization(supabase, user.id, preferred);
  return current ? { ...current, user } : null;
});

/** Guard for pages inside the app: users without an organization go to onboarding. */
export async function requireCurrentOrganization(): Promise<CurrentContext> {
  const current = await getCurrentOrganization();
  if (!current) redirect('/onboarding');
  return current;
}

/** Call from Server Actions / Route Handlers only (cookies are read-only while rendering). */
export async function setCurrentOrganizationCookie(organizationId: string): Promise<void> {
  (await cookies()).set(CURRENT_ORG_COOKIE, organizationId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  });
}
