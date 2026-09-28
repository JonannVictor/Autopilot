import { NextResponse, type NextRequest } from 'next/server';
import { safeNextPath } from '@/lib/auth/redirect';
import { createClient } from '@/lib/supabase/server';

/**
 * PKCE callback for links sent by Supabase Auth with the default email
 * templates (signup confirmation, password recovery): exchanges `?code=` for a
 * session cookie and continues to `?next=` (same-origin paths only).
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const code = searchParams.get('code');
  const next = safeNextPath(searchParams.get('next'));

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, request.url));
    console.error('[auth] exchangeCodeForSession failed', error.code, error.message);
  } else if (searchParams.get('error')) {
    console.error('[auth] callback error', searchParams.get('error_code'), searchParams.get('error_description'));
  }

  return NextResponse.redirect(new URL('/login?error=link_invalid', request.url));
}
