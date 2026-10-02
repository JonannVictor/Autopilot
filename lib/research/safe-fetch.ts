// Fetches one public resource — a web page for the company research, an image
// such as the brand logo for the Creative Engine — with SSRF protection and
// hard limits. No crawler: callers decide which (few) URLs to request.
//
// - Every URL (the first one and each redirect) goes through assertPublicUrl().
// - The DNS lookup used for the connection itself rejects private addresses,
//   so what is checked is exactly what is connected to (no rebinding window).
// - Redirects are followed manually (max MAX_REDIRECTS), re-checked each hop.
// - Timeout for the whole request and a byte cap on the (decompressed) body.
// - Only the expected content types are read (HTML for pages, images for
//   fetchPublicImage); anything else is refused before downloading it.

import 'server-only';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { assertPublicUrl, isBlockedAddress, UnsafeUrlError } from './url-safety';

export const FETCH_LIMITS = {
  timeoutMs: 8_000,
  maxBytes: 1_500_000,
  maxRedirects: 3,
} as const;

export class FetchPageError extends Error {
  constructor(
    readonly reason: 'timeout' | 'too_large' | 'not_html' | 'not_image' | 'status' | 'network' | 'too_many_redirects',
    readonly status?: number,
  ) {
    super(`fetch_page:${reason}${status ? `:${status}` : ''}`);
    this.name = 'FetchPageError';
  }
}

export type FetchedPage = { url: URL; status: number; contentType: string; body: string };
export type FetchedResource = { url: URL; status: number; contentType: string; body: Buffer };

/** One HTTP exchange, without following redirects. Injectable for tests. */
export type Transport = (
  url: URL,
  options: { signal: AbortSignal; maxBytes: number },
) => Promise<{
  status: number;
  headers: Record<string, string | undefined>;
  body: () => Promise<Buffer>;
  /** Drops the response without reading it (redirects, refused types). */
  discard?: () => void;
}>;

type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const defaultResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses),
    ),
  );

/**
 * DNS lookup for http(s).request that refuses a hostname if ANY of its
 * addresses is private/internal (a mixed answer is a classic rebinding trick).
 */
export function createSafeLookup(resolve: Resolver = defaultResolver): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname)
      .then((addresses) => {
        if (addresses.length === 0 || addresses.some((entry) => isBlockedAddress(entry.address))) {
          throw new UnsafeUrlError('private_address');
        }
        if (options.all) {
          callback(null, addresses);
        } else {
          const family = options.family === 6 || options.family === 'IPv6' ? 6 : options.family === 4 || options.family === 'IPv4' ? 4 : 0;
          const chosen = addresses.find((entry) => !family || entry.family === family) ?? addresses[0];
          callback(null, chosen.address, chosen.family);
        }
      })
      .catch((error: NodeJS.ErrnoException) => callback(error, '', 0));
  };
}

const USER_AGENT = 'AutopilotBot/0.1 (+company profile research; single visit requested by the site owner)';
const HTML_ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';

async function readLimited(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) {
      stream.destroy();
      throw new FetchPageError('too_large');
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Node http(s) transport with the safe DNS lookup. */
export function createNodeTransport(resolve?: Resolver, { accept = HTML_ACCEPT }: { accept?: string } = {}): Transport {
  const lookup = createSafeLookup(resolve);
  return (url, { signal, maxBytes }) =>
    new Promise((resolvePromise, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const request = client.request(
        url,
        {
          method: 'GET',
          lookup,
          signal,
          // No shared keep-alive pool: every connection goes through the lookup above.
          agent: false,
          headers: {
            'user-agent': USER_AGENT,
            accept,
            'accept-language': 'pt-BR,pt;q=0.9,en;q=0.5',
            'accept-encoding': 'gzip, deflate, br',
          },
        },
        (response) => {
          const headers: Record<string, string | undefined> = {};
          for (const [key, value] of Object.entries(response.headers)) {
            headers[key] = Array.isArray(value) ? value.join(', ') : value;
          }
          resolvePromise({
            status: response.statusCode ?? 0,
            headers,
            discard: () => response.destroy(),
            body: () => {
              const encoding = (headers['content-encoding'] ?? '').trim().toLowerCase();
              // Decompressed size is what is capped (zip bombs), compressed size too.
              const decoder =
                encoding === 'gzip' || encoding === 'x-gzip'
                  ? zlib.createGunzip()
                  : encoding === 'deflate'
                    ? zlib.createInflate()
                    : encoding === 'br'
                      ? zlib.createBrotliDecompress()
                      : null;
              if (!decoder) return readLimited(response, maxBytes);
              response.on('error', (error) => decoder.destroy(error));
              return readLimited(response.pipe(decoder), maxBytes);
            },
          });
        },
      );
      request.on('error', reject);
      request.end();
    });
}

const HTML_TYPES = ['text/html', 'application/xhtml+xml'];

function decodeBody(body: Buffer, contentType: string): string {
  const fromHeader = contentType.match(/charset=["']?([\w-]+)/i)?.[1];
  const fromMeta = body
    .subarray(0, 2048)
    .toString('latin1')
    .match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];
  const charset = (fromHeader ?? fromMeta ?? 'utf-8').toLowerCase();
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

type FetchOptions = { transport?: Transport; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number; maxRedirects?: number };

/**
 * GETs a public resource whose content type is one of `types`. Throws
 * UnsafeUrlError (blocked URL or redirect target) or FetchPageError (timeout,
 * size, status, type — `refusal` —, network).
 */
export async function fetchPublicResource(
  input: string | URL,
  {
    types,
    refusal,
    accept,
    transport = createNodeTransport(undefined, { accept }),
    signal,
    timeoutMs = FETCH_LIMITS.timeoutMs,
    maxBytes = FETCH_LIMITS.maxBytes,
    maxRedirects = FETCH_LIMITS.maxRedirects,
  }: FetchOptions & { types: readonly string[]; refusal: 'not_html' | 'not_image'; accept?: string },
): Promise<FetchedResource> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const allowed = (contentType: string) => types.some((type) => contentType.includes(type));

  let url = assertPublicUrl(input);
  for (let hop = 0; ; hop++) {
    let response: Awaited<ReturnType<Transport>>;
    try {
      response = await transport(url, { signal: combined, maxBytes });
    } catch (error) {
      if (error instanceof UnsafeUrlError) throw error;
      if (timeout.aborted) throw new FetchPageError('timeout');
      if (signal?.aborted) throw error;
      throw new FetchPageError('network');
    }

    const { status, headers } = response;
    const contentType = (headers['content-type'] ?? '').toLowerCase();
    const declaredLength = Number(headers['content-length']);
    const redirect = status >= 300 && status < 400 ? headers.location : undefined;
    if (redirect || status < 200 || status >= 300 || !allowed(contentType)) {
      response.discard?.();
    }

    if (redirect) {
      if (hop >= maxRedirects) throw new FetchPageError('too_many_redirects');
      let next: URL;
      try {
        next = new URL(redirect, url);
      } catch {
        throw new UnsafeUrlError('invalid');
      }
      url = assertPublicUrl(next, url);
      continue;
    }
    if (status < 200 || status >= 300) throw new FetchPageError('status', status);

    if (!allowed(contentType)) throw new FetchPageError(refusal);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      response.discard?.();
      throw new FetchPageError('too_large');
    }

    let body: Buffer;
    try {
      body = await response.body();
    } catch (error) {
      if (error instanceof FetchPageError) throw error;
      if (timeout.aborted) throw new FetchPageError('timeout');
      if (signal?.aborted) throw error;
      throw new FetchPageError('network');
    }
    return { url, status, contentType, body };
  }
}

/**
 * GETs a public HTML page. Throws UnsafeUrlError (blocked URL or redirect
 * target) or FetchPageError (timeout, size, status, type, network).
 */
export async function fetchPublicPage(input: string | URL, options: FetchOptions = {}): Promise<FetchedPage> {
  const { body, ...rest } = await fetchPublicResource(input, { ...options, types: HTML_TYPES, refusal: 'not_html' });
  return { ...rest, body: decodeBody(body, rest.contentType) };
}

/** Raster formats accepted as images (SVG is not: it is a document, not pixels). */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'] as const;

/** GETs a public raster image (PNG, JPEG, WebP), e.g. the brand logo. Same protections as fetchPublicPage. */
export async function fetchPublicImage(input: string | URL, options: FetchOptions = {}): Promise<FetchedResource> {
  return fetchPublicResource(input, { ...options, types: IMAGE_TYPES, refusal: 'not_image', accept: 'image/png,image/jpeg,image/webp;q=0.9,*/*;q=0.1' });
}
