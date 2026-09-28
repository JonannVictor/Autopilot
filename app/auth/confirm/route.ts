import type { EmailOtpType } from '@supabase/supabase-js';
import { NextResponse, type NextRequest } from 'next/server';
import { safeNextPath } from '@/lib/auth/redirect';
import { createClient } from '@/lib/supabase/server';

const OTP_TYPES: readonly EmailOtpType[] = ['signup', 'email', 'recovery', 'invite', 'magiclink', 'email_change'];

/**
 * Token-hash callback for email templates that link to
 * `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=...`.
 * Unlike the PKCE flow it also works when the link is opened on another
 * device or browser than the one that requested it.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;
  const fallback = type === 'recovery' ? '/reset-password' : '/onboarding';
  const next = safeNextPath(searchParams.get('next'), fallback);

  if (tokenHash && type && OTP_TYPES.includes(type)) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) return NextResponse.redirect(new URL(next, request.url));
    console.error('[auth] verifyOtp failed', error.code, error.message);
  }

  return NextResponse.redirect(new URL('/login?error=link_invalid', request.url));
}
