// SSRF guard for URLs typed by users. Two layers, both required:
//  1. assertPublicUrl(): static checks on the URL itself (protocol, credentials,
//     port, hostname, IP literals) — cheap, runs before any network access;
//  2. isBlockedAddress(): every address a hostname resolves to, checked at
//     connection time by the fetcher's DNS lookup (lib/research/safe-fetch.ts),
//     so a public name pointing at a private IP (or DNS rebinding between a
//     check and the connection) cannot reach internal services.
// Framework-agnostic and free of I/O: unit-tested directly.

import { BlockList, isIP } from 'node:net';

export class UnsafeUrlError extends Error {
  constructor(readonly reason: UnsafeUrlReason) {
    super(`unsafe_url:${reason}`);
    this.name = 'UnsafeUrlError';
  }
}

export type UnsafeUrlReason =
  | 'invalid'
  | 'protocol'
  | 'credentials'
  | 'port'
  | 'hostname'
  | 'private_address'
  | 'downgrade';

/** Only the default web ports: no probing of other services on a public host. */
const ALLOWED_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443' };

/** Names that never point at the public internet (or are cloud metadata services). */
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'kubernetes',
  'kubernetes.default',
]);
const BLOCKED_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.intranet',
  '.lan',
  '.home',
  '.home.arpa',
  '.corp',
  '.private',
  '.test',
  '.invalid',
  '.example',
  '.onion',
  '.arpa',
];

// Private, loopback, link-local (cloud metadata 169.254.169.254), CGNAT
// (Alibaba metadata 100.100.100.200), multicast, reserved and documentation
// ranges. IPv6 ranges that embed IPv4 (mapped, NAT64, 6to4) are unwrapped by
// isBlockedAddress() and the IPv4 inside is checked too.
const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // IPv4-compatible (deprecated)
  ['100::', 64], // discard
  ['2001::', 32], // Teredo
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // unique local (includes AWS fd00:ec2::254 metadata)
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv6');
}

function expandIpv6(address: string): number[] | null {
  let value = address.toLowerCase();
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);
  // Trailing dotted IPv4 ("::ffff:1.2.3.4") → two hextets.
  const dotted = value.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    if (isIP(dotted[2]) !== 4) return null;
    const [a, b, c, d] = dotted[2].split('.').map(Number);
    value = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const parts = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const numbers = parts.map((part) => (/^[0-9a-f]{1,4}$/.test(part) ? parseInt(part, 16) : NaN));
  return numbers.length === 8 && numbers.every((n) => !Number.isNaN(n)) ? numbers : null;
}

function ipv4FromHextets(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

/** The IPv4 address embedded in an IPv6 one (mapped, NAT64, 6to4), if any. */
function embeddedIpv4(hextets: number[]): string | null {
  const [a, b, c, d, e, f, g, h] = hextets;
  // ::ffff:a.b.c.d (IPv4-mapped)
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return ipv4FromHextets(g, h);
  // 64:ff9b::a.b.c.d and 64:ff9b:1::/48 (NAT64)
  if (a === 0x64 && b === 0xff9b) return ipv4FromHextets(g, h);
  // 2002:AABB:CCDD::/16 (6to4)
  if (a === 0x2002) return ipv4FromHextets(b, c);
  return null;
}

/**
 * True when the IP must never be contacted: anything that is not a plain
 * public unicast address. Unknown formats are blocked (fail closed).
 */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, 'ipv4');
  if (family !== 6) return true;

  const hextets = expandIpv6(address);
  if (!hextets) return true;
  const embedded = embeddedIpv4(hextets);
  if (embedded && isBlockedAddress(embedded)) return true;
  // Normalized form, so BlockList sees the same address whatever the notation.
  return BLOCKED.check(hextets.map((n) => n.toString(16)).join(':'), 'ipv6');
}

function isBlockedHostname(hostname: string): boolean {
  if (BLOCKED_HOSTNAMES.has(hostname)) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return true;
  // Single-label names ("intranet", "db") resolve through local search domains.
  return !hostname.includes('.');
}

/**
 * Parses and checks a URL before any network access. Throws UnsafeUrlError.
 * `previous` is the URL that redirected here: HTTPS → HTTP downgrades are refused.
 */
export function assertPublicUrl(raw: string | URL, previous?: URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('invalid');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new UnsafeUrlError('protocol');
  if (previous?.protocol === 'https:' && url.protocol === 'http:') throw new UnsafeUrlError('downgrade');
  if (url.username || url.password) throw new UnsafeUrlError('credentials');
  if (url.port && url.port !== ALLOWED_PORTS[url.protocol]) throw new UnsafeUrlError('port');

  // WHATWG URL already turned "2130706433", "0x7f.1" and friends into dotted IPv4.
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  const literal = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname;
  if (isIP(literal)) {
    if (isBlockedAddress(literal)) throw new UnsafeUrlError('private_address');
  } else if (!hostname || isBlockedHostname(hostname)) {
    throw new UnsafeUrlError('hostname');
  }

  url.hash = '';
  return url;
}

/** Longest website URL accepted from the form. */
export const WEBSITE_MAX_LENGTH = 2048;

/**
 * Normalizes what a business owner types ("suaempresa.com.br", "www.x.com/",
 * "https://x.com") into a checked absolute URL. HTTPS is assumed when no
 * protocol is given. Throws UnsafeUrlError.
 */
export function normalizeWebsiteInput(raw: string): URL {
  const value = raw.trim();
  if (!value || value.length > WEBSITE_MAX_LENGTH || /\s/.test(value)) throw new UnsafeUrlError('invalid');
  const withProtocol = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value.replace(/^\/+/, '')}`;
  return assertPublicUrl(withProtocol);
}
