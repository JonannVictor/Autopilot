// GET /api/social/instagram/callback — Instagram sends the user back here with
// `code` and `state` (or `error`). Order: configuration → the signed state
// cookie matches `state`, is unexpired and single use (deleted on every
// answer) → the session is the SAME user who started → that user is STILL
// owner/admin of the organization in the state (read as the user, RLS; never
// from the URL) → code exchanged (long-lived token) → account verified →
// account saved, token encrypted → back to /settings. No token, code or
// platform answer ever reaches the browser or the logs.

import { NextResponse, type NextRequest } from 'next/server';
import { getSiteUrl } from '@/lib/auth/site-url';
import { getSessionUser } from '@/lib/auth/session';
import { canManageSocialAccounts } from '@/lib/organization/roles';
import { verifyOAuthState } from '@/lib/publishing/crypto';
import { publishingErrorCode, type PublishingErrorCode } from '@/lib/publishing/errors';
import {
  getPublishingDeps,
  getPublishingKeys,
  INSTAGRAM_CALLBACK_PATH,
  INSTAGRAM_OAUTH_COOKIE,
  instagramRedirectUri,
} from '@/lib/publishing/server';
import { connectAccount } from '@/lib/publishing/service';
import { parseOAuthCallback } from '@/lib/publishing/validation';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import type { OrgRole } from '@/types/domain';

function backToSettings(request: NextRequest, result: 'connected' | PublishingErrorCode) {
  const response = NextResponse.redirect(new URL(`/settings?instagram=${result}#redes-sociais`, request.url), {
    headers: { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' },
  });
  // Single use: whatever happened, this state is gone.
  response.cookies.set(INSTAGRAM_OAUTH_COOKIE, '', { path: INSTAGRAM_CALLBACK_PATH, maxAge: 0, httpOnly: true, sameSite: 'lax' });
  return response;
}

export async function GET(request: NextRequest) {
  const keys = getPublishingKeys();
  if (!keys) return backToSettings(request, 'not_configured');

  const query = parseOAuthCallback(request.nextUrl.searchParams);
  const state = verifyOAuthState(request.cookies.get(INSTAGRAM_OAUTH_COOKIE)?.value, query.state, keys);
  // A callback that this browser did not start (another user, another context, replay, expired).
  if (!state) return backToSettings(request, 'oauth_state_invalid');
  if (query.error) return backToSettings(request, 'oauth_denied');
  if (!query.code) return backToSettings(request, 'oauth_failed');

  const user = await getSessionUser();
  if (!user || user.id !== state.userId) return backToSettings(request, 'oauth_state_invalid');

  // The role now, for the organization the connection was started for.
  const supabase = await createClient();
  const { data: membership, error: membershipError } = await supabase
    .from('organization_members')
    .select('role')
    .eq('organization_id', state.organizationId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (membershipError) {
    console.error('[publishing] callback membership check failed', membershipError.code);
    return backToSettings(request, 'oauth_failed');
  }
  if (!membership || !canManageSocialAccounts(membership.role as OrgRole)) return backToSettings(request, 'forbidden');

  const admin = createAdminClient();
  const deps = admin ? getPublishingDeps(admin) : null;
  if (!deps) return backToSettings(request, 'not_configured');

  try {
    await connectAccount(
      { code: query.code, redirectUri: instagramRedirectUri(await getSiteUrl()), organizationId: state.organizationId, userId: user.id },
      deps,
    );
  } catch (error) {
    const code = publishingErrorCode(error);
    // Codes only: never the platform's answer (it may echo request data).
    const detail = error instanceof Error && 'detail' in error ? (error as { detail?: unknown }).detail : undefined;
    const dbCode = (error as { code?: unknown } | null)?.code;
    console.error(
      '[publishing] connect failed',
      JSON.stringify({ organizationId: state.organizationId, errorCode: code, detail: detail ?? null, dbCode: typeof dbCode === 'string' ? dbCode : null }),
    );
    return backToSettings(request, code === 'unexpected' || code === 'meta_error' ? 'oauth_failed' : code);
  }
  return backToSettings(request, 'connected');
}
