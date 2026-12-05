import { NextResponse, type NextRequest } from 'next/server';
import { updateSession } from '@/lib/supabase/proxy';

export async function proxy(request: NextRequest) {
  if (process.env.NODE_ENV === 'production') {
    const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim().toLowerCase();
    if (forwardedProto !== 'https') {
      const httpsUrl = request.nextUrl.clone();
      httpsUrl.protocol = 'https:';
      return NextResponse.redirect(httpsUrl, 301);
    }
  }

  // Static assets still receive the HTTPS redirect above, but do not need a
  // Supabase session refresh.
  const pathname = request.nextUrl.pathname;
  const isStaticAsset =
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/_next/image') ||
    pathname === '/favicon.ico' ||
    /\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$/i.test(pathname);

  if (isStaticAsset) return NextResponse.next();

  return updateSession(request);
}

export const config = {
  matcher: ['/:path*'],
};
