import 'server-only';
import { headers } from 'next/headers';

/**
 * Absolute origin used in links sent by email (confirmation, password reset).
 * SITE_URL is authoritative; the request host is only a development fallback.
 * Either way, Supabase only follows redirects on its Redirect URLs allow list.
 */
export async function getSiteUrl(): Promise<string> {
  const configured = process.env.SITE_URL;
  if (configured) return configured.replace(/\/+$/, '');

  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}
