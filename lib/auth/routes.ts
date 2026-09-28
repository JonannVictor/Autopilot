// Route access map used by proxy.ts. Everything not listed here requires a session.

const PUBLIC_PATHS = new Set(['/', '/login', '/signup', '/forgot-password']);
// Email confirmation / password recovery callbacks and sign-out.
const PUBLIC_PREFIXES = ['/auth/'];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** `/login?next=<original path + query>` for an unauthenticated request. */
export function loginRedirectPath(pathname: string, search: string): string {
  return `/login?next=${encodeURIComponent(`${pathname}${search}`)}`;
}
