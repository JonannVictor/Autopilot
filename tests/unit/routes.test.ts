import { describe, expect, it } from 'vitest';
import { isPublicPath, loginRedirectPath } from '@/lib/auth/routes';

describe('isPublicPath', () => {
  it.each(['/', '/login', '/signup', '/forgot-password', '/auth/callback', '/auth/confirm', '/auth/signout', '/api/internal/scheduler'])(
    '%s is public',
    (path) => expect(isPublicPath(path)).toBe(true),
  );

  it.each([
    '/dashboard',
    '/brand',
    '/strategy',
    '/api/strategy/generate',
    '/content',
    '/calendar',
    '/settings',
    '/onboarding',
    '/reset-password',
    '/login-admin',
    '/authx',
    '/dashboard/auth/x',
    '/api/internal/scheduler/x',
    '/api/internal',
    '/api/publishing/schedule',
  ])('%s is protected', (path) => expect(isPublicPath(path)).toBe(false));
});

describe('loginRedirectPath', () => {
  it('keeps the original path and query in next', () => {
    expect(loginRedirectPath('/dashboard', '')).toBe('/login?next=%2Fdashboard');
    expect(loginRedirectPath('/brand', '?tab=voz&x=1')).toBe('/login?next=%2Fbrand%3Ftab%3Dvoz%26x%3D1');
  });
});
