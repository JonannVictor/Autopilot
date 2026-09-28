import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

export type Credentials = { email: string; password: string };
type Client = SupabaseClient<Database>;

export const env = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? '',
  publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '',
  appUrl: (process.env.TEST_APP_URL ?? '').replace(/\/+$/, ''),
  a: { email: process.env.TEST_USER_A_EMAIL ?? '', password: process.env.TEST_USER_A_PASSWORD ?? '' },
  b: { email: process.env.TEST_USER_B_EMAIL ?? '', password: process.env.TEST_USER_B_PASSWORD ?? '' },
};

export const supabaseConfigured = Boolean(
  env.supabaseUrl && env.publishableKey && env.a.email && env.a.password && env.b.email && env.b.password,
);
export const appConfigured = supabaseConfigured && Boolean(env.appUrl);

/** A client with only the publishable key (like the browser). Never the secret key. */
export function anonClient(): Client {
  return createClient<Database>(env.supabaseUrl, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function signIn(credentials: Credentials) {
  const client = anonClient();
  const { data, error } = await client.auth.signInWithPassword(credentials);
  if (error) throw new Error(`Test sign-in failed for ${credentials.email}: ${error.message}`);
  return { client, user: data.user, session: data.session };
}

/** Deletes every organization the user owns (owners may delete via RLS). Keeps tests re-runnable. */
export async function deleteOwnedOrganizations(client: Client, userId: string) {
  const { data, error } = await client
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', userId)
    .eq('role', 'owner');
  if (error) throw error;
  const ids = (data ?? []).map((row) => row.organization_id);
  if (ids.length === 0) return;
  const { error: deleteError } = await client.from('organizations').delete().in('id', ids);
  if (deleteError) throw deleteError;
}

// -----------------------------------------------------------------------------
// HTTP helpers for the running Next.js app
// -----------------------------------------------------------------------------

/** Minimal cookie jar: enough to carry the Supabase session cookies between requests. */
export class CookieJar {
  private cookies = new Map<string, string>();

  apply(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(';').map((part) => part.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const expired = attributes.some((attr) => {
        const [key, val = ''] = attr.split('=');
        if (key.toLowerCase() === 'max-age') return Number(val) <= 0;
        if (key.toLowerCase() === 'expires') return new Date(val).getTime() <= Date.now();
        return false;
      });
      if (expired || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  set(name: string, value: string) {
    this.cookies.set(name, value);
  }

  names() {
    return [...this.cookies.keys()];
  }

  hasSession() {
    return this.names().some((name) => /^sb-.+-auth-token(\.\d+)?$/.test(name));
  }

  clone() {
    const copy = new CookieJar();
    this.cookies.forEach((value, name) => copy.set(name, value));
    return copy;
  }

  header() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

export async function appFetch(
  path: string,
  { jar, method = 'GET', body, origin = env.appUrl }: { jar?: CookieJar; method?: string; body?: BodyInit; origin?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (jar) headers.cookie = jar.header();
  if (method !== 'GET') headers.origin = origin;

  const response = await fetch(`${env.appUrl}${path}`, { method, body, headers, redirect: 'manual' });
  jar?.apply(response);
  return response;
}

/** Location header as a path relative to the app (asserts it stays on the app origin). */
export function redirectPath(response: Response): string | null {
  const location = response.headers.get('location');
  if (!location) return null;
  const url = new URL(location, env.appUrl);
  if (url.origin !== new URL(env.appUrl).origin) return `EXTERNAL:${url.href}`;
  return `${url.pathname}${url.search}`;
}

function decodeEntities(value: string) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function hiddenInputs(html: string): [string, string][] {
  return [...html.matchAll(/<input\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => /type="hidden"/.test(tag))
    .map((tag) => [
      decodeEntities(tag.match(/\bname="([^"]*)"/)?.[1] ?? ''),
      decodeEntities(tag.match(/\bvalue="([^"]*)"/)?.[1] ?? ''),
    ]);
}

/**
 * Submits the page's Server Action form the way a browser without JavaScript
 * does (progressive enhancement): GET the page, copy React's hidden action
 * fields, POST multipart form data to the same URL.
 */
export async function submitForm(path: string, jar: CookieJar, fields: Record<string, string>) {
  const page = await appFetch(path, { jar });
  if (page.status !== 200) throw new Error(`GET ${path} returned ${page.status} (${redirectPath(page)})`);
  const html = await page.text();

  const form = new FormData();
  for (const [name, value] of hiddenInputs(html)) {
    if (name && !(name in fields)) form.append(name, value);
  }
  for (const [name, value] of Object.entries(fields)) form.append(name, value);

  return appFetch(path, { jar, method: 'POST', body: form });
}
