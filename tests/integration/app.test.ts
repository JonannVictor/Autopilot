// End-to-end over HTTP against the running app (TEST_APP_URL). Forms are
// submitted like a browser without JavaScript, so the real Server Actions
// (login, onboarding, password reset) and route handlers run unchanged.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import {
  anonClient,
  appConfigured,
  appFetch,
  CookieJar,
  deleteOwnedOrganizations,
  env,
  redirectPath,
  signIn,
  submitForm,
} from './helpers';

type SignedIn = Awaited<ReturnType<typeof signIn>>;

describe.skipIf(!appConfigured)('App: authentication, onboarding and session over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let orgB: Organization;
  const jar = new CookieJar();

  beforeAll(async () => {
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgB = await createOrganization(b.client, { name: 'Org B App', city: 'Olinda' });
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  describe('without a session', () => {
    it.each(['/', '/login', '/signup', '/forgot-password'])('%s is public', async (path) => {
      expect((await appFetch(path)).status).toBe(200);
    });

    it.each([
      ['/dashboard', '/login?next=%2Fdashboard'],
      ['/brand?tab=voz', '/login?next=%2Fbrand%3Ftab%3Dvoz'],
      ['/settings', '/login?next=%2Fsettings'],
      ['/onboarding', '/login?next=%2Fonboarding'],
      ['/reset-password', '/login?next=%2Freset-password'],
    ])('%s redirects to %s', async (path, expected) => {
      const response = await appFetch(path);
      expect(response.status).toBe(307);
      expect(redirectPath(response)).toBe(expected);
    });

    it('callback without a code fails safely', async () => {
      expect(redirectPath(await appFetch('/auth/callback'))).toBe('/login?error=link_invalid');
    });

    it('callback / confirm with an invalid token never follow an external next', async () => {
      const callback = await appFetch('/auth/callback?code=invalid&next=https://evil.com');
      expect(redirectPath(callback)).toBe('/login?error=link_invalid');
      const confirm = await appFetch('/auth/confirm?token_hash=invalid&type=email&next=//evil.com');
      expect(redirectPath(confirm)).toBe('/login?error=link_invalid');
    });

    it('the login page shows the link error message', async () => {
      const html = await (await appFetch('/login?error=link_invalid')).text();
      expect(html).toContain('O link é inválido ou expirou');
    });
  });

  describe('login', () => {
    it('rejects a wrong password without creating a session', async () => {
      const attempt = new CookieJar();
      const response = await submitForm('/login', attempt, { email: env.a.email, password: 'senha-errada-123' });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Email ou senha incorretos.');
      expect(attempt.hasSession()).toBe(false);
    });

    it('ignores an external next after login', async () => {
      const attempt = new CookieJar();
      const response = await submitForm('/login?next=https://evil.com', attempt, {
        email: env.a.email,
        password: env.a.password,
        next: 'https://evil.com',
      });
      expect(response.status).toBe(303);
      expect(redirectPath(response)).toBe('/dashboard');
    });

    it('signs in, sets the session cookie and honors a safe next', async () => {
      const response = await submitForm('/login?next=%2Fbrand', jar, {
        email: env.a.email,
        password: env.a.password,
      });
      expect(response.status).toBe(303);
      expect(redirectPath(response)).toBe('/brand');
      expect(jar.hasSession()).toBe(true);
    });

    it('a signed-in user visiting /login goes to the app', async () => {
      expect(redirectPath(await appFetch('/login', { jar }))).toBe('/dashboard');
    });
  });

  describe('first access: onboarding', () => {
    it('a user without organization is sent to onboarding', async () => {
      const response = await appFetch('/dashboard', { jar });
      expect(response.status).toBe(307);
      expect(redirectPath(response)).toBe('/onboarding');
      expect(await (await appFetch('/onboarding', { jar })).text()).toContain('Crie a organização da sua empresa');
    });

    it('validates the form on the server', async () => {
      const response = await submitForm('/onboarding', jar, { name: 'Org A App', segment: '', city: '', description: '' });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('Informe o segmento.');
      expect(html).toContain('Informe a cidade.');
    });

    it('creates the organization through the RPC and enters the dashboard', async () => {
      const response = await submitForm('/onboarding', jar, {
        name: 'Org A App',
        segment: 'Agência digital',
        city: 'Recife',
        description: 'Organização criada pelo onboarding.',
      });
      expect(response.status).toBe(303);
      expect(redirectPath(response)).toBe('/dashboard');
      expect(jar.names()).toContain('autopilot_org');

      const { data } = await a.client
        .from('organization_members')
        .select('role, organization:organizations(name, city)')
        .eq('user_id', a.user.id);
      expect(data).toEqual([{ role: 'owner', organization: { name: 'Org A App', city: 'Recife' } }]);
    });

    it('the dashboard shows the real organization and the role', async () => {
      const response = await appFetch('/dashboard', { jar });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain('Org A App');
      expect(html).toContain('Proprietário');
      expect(html).toContain(env.a.email);
      expect(html).not.toContain('Org B App');
      expect(html).not.toContain('Hineni');
    });

    it('onboarding is skipped once the user has an organization', async () => {
      expect(redirectPath(await appFetch('/onboarding', { jar }))).toBe('/dashboard');
    });
  });

  describe('tenant isolation through the app', () => {
    it('pointing the current-organization cookie at B does not expose B', async () => {
      const tampered = jar.clone();
      tampered.set('autopilot_org', orgB.id);
      const html = await (await appFetch('/dashboard', { jar: tampered })).text();
      expect(html).toContain('Org A App');
      expect(html).not.toContain('Org B App');
    });

    it('the user of B sees only B', async () => {
      const bJar = new CookieJar();
      await submitForm('/login', bJar, { email: env.b.email, password: env.b.password });
      const html = await (await appFetch('/dashboard', { jar: bJar })).text();
      expect(html).toContain('Org B App');
      expect(html).not.toContain('Org A App');
    });
  });

  describe('password recovery', () => {
    it('requesting a reset never reveals whether the account exists', async () => {
      const response = await submitForm('/forgot-password', new CookieJar(), { email: 'nao-existe@autopilot.test' });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Se existir uma conta com esse email');
    });

    it('updates the password from the reset page', async () => {
      const newPassword = `${env.a.password}-novo`;
      const mismatch = await submitForm('/reset-password', jar, { password: newPassword, confirmation: 'outra' });
      expect(await mismatch.text()).toContain('As senhas não conferem.');

      const response = await submitForm('/reset-password', jar, { password: newPassword, confirmation: newPassword });
      expect(response.status).toBe(303);
      expect(redirectPath(response)).toBe('/dashboard');

      const client = anonClient();
      const withNew = await client.auth.signInWithPassword({ email: env.a.email, password: newPassword });
      expect(withNew.error).toBeNull();
      // Restore the original password for the next runs.
      const restored = await client.auth.updateUser({ password: env.a.password });
      expect(restored.error).toBeNull();
      await client.auth.signOut({ scope: 'local' });
    });
  });

  describe('logout', () => {
    it('rejects a cross-site logout', async () => {
      const response = await appFetch('/auth/signout', { jar: jar.clone(), method: 'POST', origin: 'https://evil.com' });
      expect(response.status).toBe(403);
    });

    it('changing the password signed out the other sessions', async () => {
      // `jar` is the browser session from before the password was restored
      // elsewhere. Rejected by the proxy or by the layout guard: either way, login.
      const response = await appFetch('/dashboard', { jar });
      expect(response.status).toBe(307);
      expect(redirectPath(response)).toMatch(/^\/login/);
    });

    it('ends the session and the old cookies stop working', async () => {
      const session = new CookieJar();
      await submitForm('/login', session, { email: env.a.email, password: env.a.password });
      const copiedBeforeLogout = session.clone();
      expect((await appFetch('/dashboard', { jar: session })).status).toBe(200);

      const response = await appFetch('/auth/signout', { jar: session, method: 'POST' });
      expect(response.status).toBe(303);
      expect(redirectPath(response)).toBe('/login');
      expect(session.hasSession()).toBe(false);

      const afterLogout = await appFetch('/dashboard', { jar: session });
      expect(afterLogout.status).toBe(307);
      expect(redirectPath(afterLogout)).toBe('/login?next=%2Fdashboard');

      // Replaying the cookies captured before logout: the session was revoked.
      const replay = await appFetch('/dashboard', { jar: copiedBeforeLogout });
      expect(replay.status).toBe(307);
      expect(redirectPath(replay)).toMatch(/^\/login/);
    });
  });
});
