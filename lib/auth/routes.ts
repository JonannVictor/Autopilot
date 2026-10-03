// Route access map used by proxy.ts. Everything not listed here requires a session.

// The scheduler's internal endpoint has no session: it checks its own secret
// (called by pg_cron through pg_net, see lib/scheduler/server.ts).
const PUBLIC_PATHS = new Set(['/', '/login', '/signup', '/forgot-password', '/api/internal/scheduler']);
// Email confirmation / password recovery callbacks and sign-out.
const PUBLIC_PREFIXES = ['/auth/'];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** `/login?next=<original path + query>` for an unauthenticated request. */
export function loginRedirectPath(pathname: string, search: string): string {
  return `/login?next=${encodeURIComponent(`${pathname}${search}`)}`;
}
