// Post-auth redirect targets come from the URL (`?next=`), so they are
// attacker-controlled. Only same-origin, in-app paths are ever followed.

export const DEFAULT_AFTER_LOGIN = '/dashboard';

const INTERNAL_ORIGIN = 'http://autopilot.internal';

// Never bounce back into the auth flow itself (loops, or re-triggering a callback).
const DISALLOWED_PREFIXES = ['/login', '/signup', '/forgot-password', '/auth/'];

/**
 * Returns a safe relative path to redirect to, or `fallback`.
 * Rejects absolute URLs, protocol-relative URLs (`//evil.com`), backslash
 * tricks (`/\evil.com`), control characters and auth routes.
 */
export function safeNextPath(raw: unknown, fallback: string = DEFAULT_AFTER_LOGIN): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  // Browsers treat `\` like `/`, and strip tabs/newlines: `/\evil.com`, `/\t/evil.com`.
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return fallback;

  let url: URL;
  try {
    url = new URL(raw, INTERNAL_ORIGIN);
  } catch {
    return fallback;
  }
  if (url.origin !== INTERNAL_ORIGIN) return fallback;

  const path = url.pathname;
  // Dot segments can normalize into a protocol-relative path: `/.//evil.com` -> `//evil.com`.
  if (path.startsWith('//')) return fallback;
  if (DISALLOWED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`))) {
    return fallback;
  }

  const result = `${path}${url.search}${url.hash}`;
  // Final guarantee: the result must resolve to the same origin it came from.
  return new URL(result, INTERNAL_ORIGIN).origin === INTERNAL_ORIGIN ? result : fallback;
}
