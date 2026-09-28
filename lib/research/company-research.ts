// Company Research: gathers the raw, public information about a company that
// the Brand Brain extraction works from. Input → Company Research → Raw
// Information (this module) → AI Extraction (lib/brand/extraction).
//
// Sources, in priority order: the website the user gave (home page plus at
// most MAX_EXTRA_PAGES same-site pages such as "sobre", "serviços",
// "contato"), the Instagram handle (recorded only: there is no integration to
// read it, and the result says so), and the notes typed by the user.
// Framework-agnostic: callable from Server Actions, Route Handlers, jobs or a
// future mobile API.

import { extractPage, type ExtractedPage } from './html';
import { FetchPageError, fetchPublicPage, type FetchedPage } from './safe-fetch';
import { UnsafeUrlError } from './url-safety';

export const RESEARCH_LIMITS = {
  /** Pages fetched besides the home page. */
  maxExtraPages: 3,
  /** Characters of page text kept per page (home page / other pages). */
  homeChars: 9_000,
  pageChars: 5_000,
  /** Characters of the whole corpus sent to the model. */
  corpusChars: 24_000,
  /** Below this much readable text, the site is treated as empty. */
  minTextChars: 80,
} as const;

export type PageKind = 'home' | 'about' | 'services' | 'products' | 'contact';

export type ResearchedPage = {
  url: string;
  kind: PageKind;
  title: string | null;
  description: string | null;
  jsonLd: string[];
  text: string;
};

export type CompanyResearchInput = {
  website: URL;
  /** Normalized handle without "@", or null. */
  instagram: string | null;
  notes: string | null;
};

export type CompanyResearch = {
  website: {
    requestedUrl: string;
    finalUrl: string;
    pages: ResearchedPage[];
    /** Extra pages that could not be read (the home page failing aborts the research). */
    failures: { url: string; reason: string }[];
  };
  /** Never read: no Instagram integration exists. Kept as user-provided information only. */
  instagram: { handle: string; accessed: false } | null;
  userNotes: string | null;
  visual: { themeColor: string | null; cssColors: string[]; logoCandidates: string[] };
};

export class ResearchError extends Error {
  constructor(
    readonly reason: 'blocked_url' | 'unreachable' | 'not_html' | 'empty',
    readonly detail?: string,
  ) {
    super(`research:${reason}${detail ? `:${detail}` : ''}`);
    this.name = 'ResearchError';
  }
}

// -----------------------------------------------------------------------------
// Relevant pages
// -----------------------------------------------------------------------------

const PAGE_PATTERNS: [Exclude<PageKind, 'home'>, RegExp][] = [
  ['about', /\b(sobre|quem[- ]somos|a[- ]empresa|empresa|nossa[- ]historia|historia|institucional|about|about[- ]us)\b/],
  ['services', /\b(servicos?|nossos[- ]servicos|solucoes|o[- ]que[- ]fazemos|especialidades|tratamentos|services?|solutions)\b/],
  ['products', /\b(produtos?|cardapio|menu|catalogo|planos|precos|products?|pricing)\b/],
  ['contact', /\b(contato|fale[- ]conosco|onde[- ]estamos|localizacao|endereco|contact|contact[- ]us)\b/],
];

/** Authenticated or transactional areas: never visited. Files are not pages. */
const SKIP_PATH =
  /(^|\/)(login|entrar|signin|sign-in|cadastro|signup|register|conta|minha-conta|account|my-account|admin|wp-admin|wp-login|painel|dashboard|carrinho|cart|checkout|pedido|logout|sair|busca|search)(\/|$)|\.(pdf|jpe?g|png|gif|webp|svg|zip|rar|docx?|xlsx?|pptx?|mp[34]|mov|avi)$/i;

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function sameSite(a: URL, b: URL): boolean {
  return a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '');
}

/** Up to `limit` same-site pages worth reading, at most one per kind. */
export function pickRelevantPages(page: ExtractedPage, limit: number = RESEARCH_LIMITS.maxExtraPages): { url: URL; kind: PageKind }[] {
  const home = page.url.href;
  const chosen = new Map<PageKind, URL>();
  for (const link of page.links) {
    if (chosen.size >= limit) break;
    const { url } = link;
    if (!sameSite(url, page.url) || url.search || url.href === home || SKIP_PATH.test(url.pathname)) continue;
    const haystack = fold(`${safeDecode(url.pathname).replace(/[/_]/g, ' ')} ${link.text}`);
    for (const [kind, pattern] of PAGE_PATTERNS) {
      if (chosen.has(kind) || [...chosen.values()].some((other) => other.href === url.href)) continue;
      if (pattern.test(haystack)) {
        chosen.set(kind, url);
        break;
      }
    }
  }
  return [...chosen.entries()].map(([kind, url]) => ({ kind, url }));
}

// -----------------------------------------------------------------------------
// Research
// -----------------------------------------------------------------------------

type FetchPage = (url: URL, options: { signal?: AbortSignal }) => Promise<FetchedPage>;

function toResearchedPage(page: ExtractedPage, kind: PageKind): ResearchedPage {
  const limit = kind === 'home' ? RESEARCH_LIMITS.homeChars : RESEARCH_LIMITS.pageChars;
  return {
    url: page.url.href,
    kind,
    title: page.title,
    description: page.description,
    jsonLd: page.jsonLd,
    text: page.text.slice(0, limit),
  };
}

function failureReason(error: unknown): string {
  if (error instanceof UnsafeUrlError) return `blocked:${error.reason}`;
  if (error instanceof FetchPageError) return error.reason;
  return 'error';
}

export async function researchCompany(
  input: CompanyResearchInput,
  { fetchPage = (url, options) => fetchPublicPage(url, options), signal }: { fetchPage?: FetchPage; signal?: AbortSignal } = {},
): Promise<CompanyResearch> {
  let homeFetched: FetchedPage;
  try {
    homeFetched = await fetchPage(input.website, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error instanceof UnsafeUrlError) throw new ResearchError('blocked_url', error.reason);
    if (error instanceof FetchPageError && error.reason === 'not_html') throw new ResearchError('not_html');
    throw new ResearchError('unreachable', failureReason(error));
  }
  const home = extractPage(homeFetched.body, homeFetched.url);

  const extras = pickRelevantPages(home);
  const settled = await Promise.allSettled(extras.map(({ url }) => fetchPage(url, { signal })));
  const pages: ResearchedPage[] = [toResearchedPage(home, 'home')];
  const failures: CompanyResearch['website']['failures'] = [];
  const cssColors = [...home.cssColors];
  const logos = [...home.logoCandidates];

  settled.forEach((result, index) => {
    const { url, kind } = extras[index];
    if (result.status === 'rejected') {
      failures.push({ url: url.href, reason: failureReason(result.reason) });
      return;
    }
    // A redirect may have left the site: only same-site content is used.
    if (!sameSite(result.value.url, homeFetched.url)) {
      failures.push({ url: url.href, reason: 'offsite_redirect' });
      return;
    }
    const page = extractPage(result.value.body, result.value.url);
    pages.push(toResearchedPage(page, kind));
    logos.push(...page.logoCandidates);
  });
  if (signal?.aborted) throw signal.reason;

  const research: CompanyResearch = {
    website: { requestedUrl: input.website.href, finalUrl: homeFetched.url.href, pages, failures },
    instagram: input.instagram ? { handle: input.instagram, accessed: false } : null,
    userNotes: input.notes,
    visual: { themeColor: home.themeColor, cssColors, logoCandidates: [...new Set(logos)].slice(0, 5) },
  };

  const readable = pages.reduce((total, page) => total + page.text.length + (page.description?.length ?? 0), 0);
  if (readable < RESEARCH_LIMITS.minTextChars && !input.notes) throw new ResearchError('empty');
  return research;
}

/**
 * The text the model reads (and that "website" evidence is checked against):
 * one section per page, capped at RESEARCH_LIMITS.corpusChars.
 */
export function buildWebsiteCorpus(research: CompanyResearch, limit: number = RESEARCH_LIMITS.corpusChars): string {
  let corpus = '';
  for (const page of research.website.pages) {
    const section = [
      `### Página (${page.kind}): ${page.url}`,
      page.title && `Título: ${page.title}`,
      page.description && `Descrição (meta): ${page.description}`,
      ...page.jsonLd.map((block) => `Dados estruturados (JSON-LD): ${block}`),
      page.text,
    ]
      .filter(Boolean)
      .join('\n');
    const room = limit - corpus.length;
    if (room <= 0) break;
    corpus += (corpus ? '\n\n' : '') + section.slice(0, room);
  }
  return corpus.slice(0, limit);
}
