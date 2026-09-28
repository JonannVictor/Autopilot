// Turns a fetched HTML page into the few things the research needs: readable
// text, metadata, JSON-LD, internal links and visual-identity hints. No DOM or
// parser dependency: the output is a best-effort text for a language model and
// for evidence checks, not a faithful rendering. Pure functions, unit-tested.

export type PageLink = { url: URL; text: string };

export type ExtractedPage = {
  url: URL;
  title: string | null;
  description: string | null;
  siteName: string | null;
  /** Compact JSON-LD blocks (valid JSON only). */
  jsonLd: string[];
  text: string;
  links: PageLink[];
  themeColor: string | null;
  /** Hex colors from inline CSS, most frequent first (grays excluded). */
  cssColors: string[];
  /** Absolute https URLs of likely logos, best first. */
  logoCandidates: string[];
};

const LIMITS = { jsonLdBlock: 4000, jsonLdBlocks: 5, links: 300, linkText: 120 } as const;

// -----------------------------------------------------------------------------
// Entities
// -----------------------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ordm: 'º',
  ordf: 'ª',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  euro: '€',
  deg: '°',
  ccedil: 'ç',
  Ccedil: 'Ç',
  szlig: 'ß',
};
const ACCENTS: Record<string, string> = { acute: '́', grave: '̀', circ: '̂', tilde: '̃', uml: '̈' };
for (const letter of 'aeiouAEIOUnNyY') {
  for (const [name, mark] of Object.entries(ACCENTS)) {
    const composed = (letter + mark).normalize('NFC');
    if (composed.length === 1) NAMED[letter + name] = composed;
  }
}

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED[entity] ?? match;
  });
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function attribute(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  if (!match) return null;
  return decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
}

function cleanInline(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function meta(html: string, key: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = (attribute(tag, 'name') ?? attribute(tag, 'property') ?? '').toLowerCase();
    if (name === key) {
      const content = attribute(tag, 'content');
      if (content) return content.replace(/\s+/g, ' ');
    }
  }
  return null;
}

function resolveUrl(href: string | null, base: URL): URL | null {
  if (!href) return null;
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** "#abc" / "#AABBCC" → "#AABBCC". */
export function normalizeHex(value: string): string | null {
  const hex = value.trim();
  if (!HEX.test(hex)) return null;
  const digits = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
  return `#${digits.toUpperCase()}`;
}

/** Near-grays (and so black/white) say nothing about a brand. */
function isGrayish(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return Math.max(r, g, b) - Math.min(r, g, b) < 24;
}

// -----------------------------------------------------------------------------
// Extraction
// -----------------------------------------------------------------------------

function jsonLdBlocks(html: string): string[] {
  const blocks: string[] = [];
  for (const match of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const compact = JSON.stringify(JSON.parse(match[1].trim()));
      if (compact.length <= LIMITS.jsonLdBlock) blocks.push(compact);
    } catch {
      // Invalid JSON-LD is ignored.
    }
    if (blocks.length >= LIMITS.jsonLdBlocks) break;
  }
  return blocks;
}

/** "logo" values anywhere inside the JSON-LD (Organization.logo, LocalBusiness.logo…). */
function jsonLdLogos(blocks: string[]): string[] {
  const logos: string[] = [];
  const visit = (value: unknown, key?: string) => {
    if (typeof value === 'string' && key === 'logo') logos.push(value);
    else if (Array.isArray(value)) value.forEach((item) => visit(item, key));
    else if (value && typeof value === 'object') {
      for (const [childKey, child] of Object.entries(value)) {
        if (key === 'logo' && childKey === 'url' && typeof child === 'string') logos.push(child);
        else visit(child, childKey);
      }
    }
  };
  blocks.forEach((block) => visit(JSON.parse(block)));
  return logos;
}

function cssColors(html: string): string[] {
  const css = [
    ...[...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]),
    ...[...html.matchAll(/\sstyle\s*=\s*"([^"]*)"/gi)].map((m) => m[1]),
  ].join('\n');
  const counts = new Map<string, number>();
  for (const match of css.matchAll(/(--[\w-]*(?:primary|secondary|brand|accent|main)[\w-]*\s*:\s*)?(#[0-9a-f]{6}\b|#[0-9a-f]{3}\b)/gi)) {
    const hex = normalizeHex(match[2]);
    if (!hex || isGrayish(hex)) continue;
    // Colors declared as brand variables weigh more than incidental ones.
    counts.set(hex, (counts.get(hex) ?? 0) + (match[1] ? 10 : 1));
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([hex]) => hex);
}

function logoCandidates(html: string, base: URL, jsonLd: string[]): string[] {
  const found: string[] = [...jsonLdLogos(jsonLd)];
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const hints = [attribute(tag, 'class'), attribute(tag, 'id'), attribute(tag, 'alt'), attribute(tag, 'src')]
      .join(' ')
      .toLowerCase();
    if (/\blogo|logo[\w-]*\b|marca/.test(hints)) found.push(attribute(tag, 'src') ?? '');
  }
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = (attribute(tag, 'rel') ?? '').toLowerCase();
    if (rel.includes('apple-touch-icon')) found.push(attribute(tag, 'href') ?? '');
  }
  const urls = found
    .map((href) => resolveUrl(href, base))
    .filter((url): url is URL => url !== null && url.protocol === 'https:' && !url.username && !url.password)
    .map((url) => url.href)
    .filter((href) => href.length <= 2048);
  return [...new Set(urls)].slice(0, 5);
}

function links(html: string, base: URL): PageLink[] {
  const result: PageLink[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const url = resolveUrl(attribute(`<a ${match[1]}>`, 'href'), base);
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) continue;
    url.hash = '';
    result.push({ url, text: cleanInline(match[2]).slice(0, LIMITS.linkText) });
    if (result.length >= LIMITS.links) break;
  }
  return result;
}

/** Readable text: no scripts, styles, menus or markup; one block per line, repeated lines dropped. */
export function htmlToText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|object|canvas|select|nav|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    // An unclosed script/style swallows the rest of the document, as in a browser.
    .replace(/<(script|style)\b[\s\S]*$/i, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/?(p|div|section|article|aside|header|footer|main|h[1-6]|ul|ol|li|tr|table|blockquote|address|dd|dt|figcaption|form|label)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of decodeEntities(stripped).split('\n')) {
    const line = raw.replace(/[ \t\f\v ]+/g, ' ').trim();
    if (!line || line === '-') continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line);
  }
  return lines.join('\n');
}

export function extractPage(html: string, url: URL): ExtractedPage {
  const jsonLd = jsonLdBlocks(html);
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const bodyMatch = html.match(/<body\b[^>]*>([\s\S]*)<\/body>/i);

  return {
    url,
    title: meta(html, 'og:title') ?? (titleMatch ? cleanInline(titleMatch[1]) || null : null),
    description: meta(html, 'description') ?? meta(html, 'og:description'),
    siteName: meta(html, 'og:site_name'),
    jsonLd,
    text: htmlToText(bodyMatch ? bodyMatch[1] : html),
    links: links(html, url),
    themeColor: normalizeHex(meta(html, 'theme-color') ?? ''),
    cssColors: cssColors(html),
    logoCandidates: logoCandidates(html, url, jsonLd),
  };
}
