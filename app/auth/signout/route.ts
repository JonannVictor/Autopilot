import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { CURRENT_ORG_COOKIE } from '@/lib/organization/current';
import { createClient } from '@/lib/supabase/server';

/**
 * Ends the current session (POST only, same-origin only). Revokes the session
 * on the Supabase Auth server, so its tokens stop working even if copied, and
 * clears the session cookies.
 */
export async function POST(request: NextRequest) {
  // Plain HTML form posts carry Origin; reject cross-site logout attempts.
  if (request.headers.get('origin') !== request.nextUrl.origin) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  if (error) console.error('[auth] signOut failed', error.code, error.message);

  (await cookies()).delete(CURRENT_ORG_COOKIE);

  // 303 so the browser follows with GET.
  return NextResponse.redirect(new URL('/login', request.url), 303);
}
