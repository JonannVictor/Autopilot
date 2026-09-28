import { describe, expect, it } from 'vitest';
import { DEFAULT_AFTER_LOGIN, safeNextPath } from '@/lib/auth/redirect';

describe('safeNextPath (open redirect protection)', () => {
  it.each([
    ['/dashboard', '/dashboard'],
    ['/brand?tab=voz', '/brand?tab=voz'],
    ['/content#top', '/content#top'],
    ['/onboarding', '/onboarding'],
    ['/reset-password', '/reset-password'],
    ['/a/../dashboard', '/dashboard'],
  ])('accepts in-app path %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    'https://evil.com',
    'http://evil.com/dashboard',
    '//evil.com',
    '//evil.com/dashboard',
    '/\\evil.com',
    '\\\\evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    'javascript:alert(1)',
    'data:text/html,hi',
    'evil.com',
    'dashboard',
    '',
    ' /dashboard',
    '/login',
    '/login?next=/dashboard',
    '/signup',
    '/forgot-password',
    '/auth/callback?code=x',
    '/auth/signout',
    '/.//evil.com',
    '/a/..//evil.com',
    '/%2e//evil.com',
    `/${'a'.repeat(3000)}`,
  ])('rejects %j', (input) => {
    expect(safeNextPath(input)).toBe(DEFAULT_AFTER_LOGIN);
  });

  it('rejects non-string values', () => {
    expect(safeNextPath(undefined)).toBe(DEFAULT_AFTER_LOGIN);
    expect(safeNextPath(null)).toBe(DEFAULT_AFTER_LOGIN);
    expect(safeNextPath(['/dashboard', '//evil.com'])).toBe(DEFAULT_AFTER_LOGIN);
  });

  it('uses the given fallback', () => {
    expect(safeNextPath('//evil.com', '/reset-password')).toBe('/reset-password');
  });

  it('never returns something that leaves the origin', () => {
    const origin = 'https://app.autopilot.test';
    for (const input of ['//evil.com', '/\\evil.com', 'https://evil.com', '/%2F%2Fevil.com', '/.//evil.com']) {
      expect(new URL(safeNextPath(input), origin).origin).toBe(origin);
    }
  });
});
