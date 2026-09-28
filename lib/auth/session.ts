import 'server-only';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';

export type SessionUser = { id: string; email: string | null };

/**
 * The signed-in user, verified against the Supabase Auth server.
 *
 * proxy.ts uses getClaims(), which only checks the JWT signature locally, so
 * an access token copied before logout would stay valid until it expires.
 * getUser() asks the Auth server, which rejects tokens of revoked sessions:
 * use this for every authorization decision (layouts, pages, Server Actions).
 * Memoized per request.
 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  // Auth is per request: never prerender a route that depends on it.
  await connection();

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  return { id: data.user.id, email: data.user.email ?? null };
});

/** Guard for protected pages and Server Actions. Redirects anonymous users to /login. */
export async function requireUser(next?: string): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect(next ? `/login?next=${encodeURIComponent(next)}` : '/login');
  return user;
}
