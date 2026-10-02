// GET /api/social/instagram/connect — starts connecting the organization's
// Instagram account (Business Login for Instagram). Order: navigation from
// this site → session → current organization (server-side membership) →
// owner/admin → configuration → signed state in an httpOnly cookie → redirect
// to Instagram's official authorize URL.
//
// The state is bound to this user and this organization and expires in 10
// minutes; the callback accepts nothing else (see ../callback/route.ts).

import { NextResponse, type NextRequest } from 'next/server';
import { getSiteUrl } from '@/lib/auth/site-url';
import { getCurrentOrganization } from '@/lib/organization/current';
import { canManageSocialAccounts } from '@/lib/organization/roles';
import { createOAuthState, OAUTH_STATE_TTL_SECONDS } from '@/lib/publishing/crypto';
import {
  getInstagramAdapter,
  getPublishingKeys,
  INSTAGRAM_CALLBACK_PATH,
  INSTAGRAM_OAUTH_COOKIE,
  instagramRedirectUri,
} from '@/lib/publishing/server';

const NO_STORE = { 'cache-control': 'private, no-store' };

function backToSettings(request: NextRequest, result: string) {
  return NextResponse.redirect(new URL(`/settings?instagram=${result}#redes-sociais`, request.url), { headers: NO_STORE });
}

export async function GET(request: NextRequest) {
  // The connection starts from /settings: a link planted on another site is refused.
  if (request.headers.get('sec-fetch-site') === 'cross-site') return backToSettings(request, 'oauth_state_invalid');

  // Signed out: getCurrentOrganization() redirects to /login.
  const current = await getCurrentOrganization();
  if (!current) return NextResponse.redirect(new URL('/onboarding', request.url), { headers: NO_STORE });
  if (!canManageSocialAccounts(current.role)) return backToSettings(request, 'forbidden');

  const adapter = getInstagramAdapter();
  const keys = getPublishingKeys();
  if (!adapter || !keys) return backToSettings(request, 'not_configured');

  const { state, cookie } = createOAuthState({ organizationId: current.organization.id, userId: current.user.id }, keys);
  const redirectUri = instagramRedirectUri(await getSiteUrl());

  const response = NextResponse.redirect(adapter.authorizeUrl({ state: state.nonce, redirectUri }), { headers: NO_STORE });
  response.cookies.set(INSTAGRAM_OAUTH_COOKIE, cookie, {
    httpOnly: true,
    // Lax: sent on the top-level redirect back from instagram.com, never on cross-site subrequests.
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: INSTAGRAM_CALLBACK_PATH,
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });
  return response;
}
