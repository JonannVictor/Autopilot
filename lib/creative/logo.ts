// The organization's real logo, for composition. Never generated: either the
// Brand Brain logo file is fetched (same SSRF protection as the company
// research: public addresses only, redirects re-checked, timeout, size cap)
// and decoded, or the creative goes without a logo and the reason is
// recorded as a fallback. A logo problem never blocks a generation.

import 'server-only';
import sharp from 'sharp';
import { fetchPublicImage, FetchPageError } from '@/lib/research/safe-fetch';
import { UnsafeUrlError } from '@/lib/research/url-safety';

export const LOGO_LIMITS = { timeoutMs: 8_000, maxBytes: 4_000_000, minEdge: 24, maxEdge: 6000 } as const;

export type LogoResult = { ok: true; image: Buffer } | { ok: false; fallback: 'logo_unavailable' | 'logo_unsupported' };

export type FetchLogo = (url: string, options: { signal?: AbortSignal }) => Promise<{ body: Buffer }>;

const defaultFetch: FetchLogo = (url, { signal }) =>
  fetchPublicImage(url, { signal, timeoutMs: LOGO_LIMITS.timeoutMs, maxBytes: LOGO_LIMITS.maxBytes });

export async function loadLogo(url: string, { fetchLogo = defaultFetch, signal }: { fetchLogo?: FetchLogo; signal?: AbortSignal } = {}): Promise<LogoResult> {
  let body: Buffer;
  try {
    ({ body } = await fetchLogo(url, { signal }));
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = error instanceof UnsafeUrlError ? `blocked:${error.reason}` : error instanceof FetchPageError ? error.reason : 'error';
    console.warn('[creative] logo not loaded', reason);
    return { ok: false, fallback: error instanceof FetchPageError && error.reason === 'not_image' ? 'logo_unsupported' : 'logo_unavailable' };
  }

  // The bytes must really be a raster image of a sensible size (content-type is only a claim).
  try {
    const meta = await sharp(body).metadata();
    const format = meta.format ?? '';
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (!['png', 'jpeg', 'webp'].includes(format)) return { ok: false, fallback: 'logo_unsupported' };
    if (Math.min(width, height) < LOGO_LIMITS.minEdge || Math.max(width, height) > LOGO_LIMITS.maxEdge) return { ok: false, fallback: 'logo_unsupported' };
    return { ok: true, image: body };
  } catch {
    return { ok: false, fallback: 'logo_unsupported' };
  }
}
