// Validation step between the model and the review screen. The model's claims
// are not trusted:
//  1. the JSON must match modelOutputSchema (else ExtractionError);
//  2. every "website"/"user" claim must quote an excerpt that really exists in
//     the site text / the user's notes — otherwise it is downgraded to
//     "inferred" with low confidence;
//  3. fact-type data that cannot be inferred (city, name, services, prices,
//     differentials, forbidden words) is dropped unless verified;
//  4. inferred values are capped below full confidence, and a "segment" that
//     reads like a description or a list of services is dropped;
//  5. everything is cut to the Brand Brain limits, and merged with what is
//     already saved (nothing saved is lost silently).
// Pure: unit-tested without a model.

import { BRAND_LIMITS } from '@/lib/brand/limits';
import type { BrandProfile, Service } from '@/lib/brand/types';
import { cleanList, MAX_PRICE } from '@/lib/brand/validation';
import { buildWebsiteCorpus, type CompanyResearch } from '@/lib/research/company-research';
import { ExtractionError } from './model';
import type { ExistingOrganization } from './prompt';
import {
  modelOutputSchema,
  type BrandSuggestion,
  type ModelField,
  type ModelItem,
  type SuggestedColor,
  type SuggestedItem,
  type SuggestedService,
  type SuggestedText,
} from './schema';

export type ExistingBrand = { organization: ExistingOrganization; profile: BrandProfile; services: Pick<Service, 'name'>[] };

/** Inferred values never look certain. */
export const INFERRED_MAX_CONFIDENCE = 0.7;
/** A website/user claim whose excerpt was not found. */
const UNVERIFIED_CONFIDENCE = 0.3;
/** Below this, the review screen flags the value as low confidence. */
export const LOW_CONFIDENCE = 0.5;

const ORGANIZATION_LIMITS = { name: 120, segment: 120, city: 120, description: 1000 } as const;
const MAX_SERVICES = 20;
const MAX_SUGGESTED_COLORS = 4;
const EVIDENCE_MAX = 300;

// -----------------------------------------------------------------------------
// Evidence
// -----------------------------------------------------------------------------

/** Accent/case/punctuation-insensitive form used to compare excerpts. */
export function normalizeForMatch(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

type Corpora = { website: string; user: string };

function found(evidence: string | null, corpus: string): boolean {
  if (!evidence) return false;
  const needle = normalizeForMatch(evidence);
  return needle.length >= 3 && corpus.includes(needle);
}

type Verified = { source: 'website' | 'user' | 'inferred'; confidence: number; evidence: string | null; verified: boolean };

function verify(claim: { source: string; confidence: number; evidence: string | null }, corpora: Corpora): Verified {
  const confidence = Number.isFinite(claim.confidence) ? Math.min(1, Math.max(0, claim.confidence)) : 0;
  const evidence = claim.evidence?.trim().slice(0, EVIDENCE_MAX) || null;
  if (found(evidence, corpora.website) && claim.source !== 'user') {
    return { source: 'website', confidence, evidence, verified: true };
  }
  if (found(evidence, corpora.user)) return { source: 'user', confidence, evidence, verified: true };
  if (claim.source === 'website' || claim.source === 'user') {
    // Claimed as a fact but the quote does not exist: an inference at best.
    return { source: 'inferred', confidence: Math.min(confidence, UNVERIFIED_CONFIDENCE), evidence: null, verified: false };
  }
  return { source: 'inferred', confidence: Math.min(confidence, INFERRED_MAX_CONFIDENCE), evidence, verified: false };
}

// -----------------------------------------------------------------------------
// Fields
// -----------------------------------------------------------------------------

function clip(value: string | null | undefined, max: number): string | null {
  const text = value?.replace(/[ \t]+/g, ' ').trim();
  return text ? text.slice(0, max).trim() : null;
}

const EMPTY: SuggestedText = { value: null, source: 'inferred', confidence: 0, evidence: null };

function text(
  claim: ModelField,
  max: number,
  corpora: Corpora,
  { factOnly = false }: { factOnly?: boolean } = {},
): SuggestedText {
  const value = clip(claim.value, max);
  if (!value) return EMPTY;
  const checked = verify(claim, corpora);
  if (factOnly && !checked.verified) return EMPTY;
  return { value, source: checked.source, confidence: checked.confidence, evidence: checked.evidence };
}

const SEGMENT_MAX_WORDS = 6;
const SEGMENT_MAX_LENGTH = 60;
const SENTENCE_START =
  /^(oferecemos|oferece|criamos|cria|desenvolvemos|desenvolve|fazemos|faz|ajudamos|ajuda|atuamos|atua|somos|trabalhamos|atendemos|transformamos|levamos|entregamos|solu[cç][oõ]es\s+(para|em)\b)/i;

/**
 * A segment is a short market category ("Agência de marketing digital"), not a
 * description, a slogan or a list of services. The model sometimes mixes them
 * up; those values are dropped so the review asks the user instead.
 */
export function isSegmentLike(value: string, serviceNames: string[] = []): boolean {
  const segment = value.trim();
  if (!segment || segment.length > SEGMENT_MAX_LENGTH) return false;
  if (segment.split(/\s+/).length > SEGMENT_MAX_WORDS) return false;
  // Lists, slogans and sentences.
  if (/[,;:|•/]|\s[–—-]\s|[.!?]$/.test(segment)) return false;
  if (SENTENCE_START.test(segment) || /\sque\s/i.test(segment)) return false;
  // Service names are services, not the segment.
  const normalized = normalizeForMatch(segment);
  const services = serviceNames.map(normalizeForMatch).filter((name) => name.length >= 3);
  if (services.includes(normalized)) return false;
  if (services.filter((name) => ` ${normalized} `.includes(` ${name} `)).length >= 2) return false;
  return true;
}

/** Existing saved value wins when the suggestion is empty; otherwise it is kept as `previous`. */
function withExisting(suggested: SuggestedText, existing: string | null | undefined): SuggestedText {
  const saved = existing?.trim() || null;
  if (!saved) return suggested;
  if (!suggested.value) return { value: saved, source: 'existing', confidence: 1, evidence: null };
  if (suggested.value === saved) return { value: saved, source: 'existing', confidence: 1, evidence: null };
  return { ...suggested, previous: saved };
}

function items(
  claims: ModelItem[],
  limit: { items: number; length: number },
  corpora: Corpora,
  { factOnly = false, userOnly = false }: { factOnly?: boolean; userOnly?: boolean } = {},
): SuggestedItem[] {
  const result: SuggestedItem[] = [];
  const seen = new Set<string>();
  for (const claim of claims) {
    const value = clip(claim.value, limit.length)?.replace(/\s+/g, ' ');
    if (!value) continue;
    const key = value.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) continue;
    const checked = verify(claim, corpora);
    if (factOnly && !checked.verified) continue;
    if (userOnly && checked.source !== 'user') continue;
    seen.add(key);
    result.push({ value, source: checked.source, confidence: checked.confidence, evidence: checked.evidence });
    if (result.length >= limit.items) break;
  }
  return result;
}

/** Saved items first (kept as "existing"), then new suggestions, within the limit. */
function mergeItems(saved: string[], suggested: SuggestedItem[], max: number): SuggestedItem[] {
  const merged: SuggestedItem[] = cleanList(saved).map((value) => ({ value, source: 'existing', confidence: 1, evidence: null }));
  const keys = new Set(merged.map((item) => item.value.toLocaleLowerCase('pt-BR')));
  for (const item of suggested) {
    if (merged.length >= max) break;
    if (keys.has(item.value.toLocaleLowerCase('pt-BR'))) continue;
    keys.add(item.value.toLocaleLowerCase('pt-BR'));
    merged.push(item);
  }
  return merged.slice(0, max);
}

// -----------------------------------------------------------------------------
// Services
// -----------------------------------------------------------------------------

function digits(value: string): string {
  return value.replace(/\D/g, '');
}

/** The price only survives if its quoted excerpt exists and contains that number. */
function verifiedPrice(price: number | null, evidence: string | null, corpora: Corpora): number | null {
  if (price === null || !Number.isFinite(price) || price < 0 || price > MAX_PRICE) return null;
  if (!evidence || !(found(evidence, corpora.website) || found(evidence, corpora.user))) return null;
  const rounded = Math.round(price * 100) / 100;
  const integer = String(Math.trunc(rounded));
  const cents = rounded.toFixed(2).replace('.', '');
  const quoted = digits(evidence);
  return quoted.includes(cents) || quoted.includes(integer) ? rounded : null;
}

function services(output: ReturnType<typeof modelOutputSchema.parse>['services'], corpora: Corpora, existing: ExistingBrand): SuggestedService[] {
  const registered = new Set(existing.services.map((service) => service.name.trim().toLocaleLowerCase('pt-BR')));
  const seen = new Set<string>();
  const result: SuggestedService[] = [];
  for (const claim of output) {
    const name = clip(claim.name, BRAND_LIMITS.serviceName)?.replace(/\s+/g, ' ');
    if (!name) continue;
    const key = name.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) continue;
    const checked = verify(claim, corpora);
    // Services are facts: only those the site or the owner actually mention.
    if (!checked.verified || checked.source === 'inferred') continue;
    seen.add(key);
    result.push({
      name,
      description: clip(claim.description, BRAND_LIMITS.serviceDescription),
      price: verifiedPrice(claim.price, claim.priceEvidence, corpora),
      source: checked.source,
      confidence: checked.confidence,
      evidence: checked.evidence,
      alreadyRegistered: registered.has(key),
    });
    if (result.length >= MAX_SERVICES) break;
  }
  return result;
}

// -----------------------------------------------------------------------------
// Visual identity (deterministic, from the HTML — not from the model)
// -----------------------------------------------------------------------------

function colors(research: CompanyResearch, saved: BrandProfile['colors']): SuggestedColor[] {
  const result: SuggestedColor[] = saved.map((color) => ({ ...color, source: 'existing' }));
  const known = new Set(result.map((color) => color.hex.toUpperCase()));
  const candidates: SuggestedColor[] = [];
  if (research.visual.themeColor) {
    candidates.push({ hex: research.visual.themeColor, name: 'cor do tema do site', source: 'website' });
  }
  for (const hex of research.visual.cssColors) {
    // Colors used in the site's CSS: which one is the brand color is a guess.
    candidates.push({ hex, name: 'usada no site', source: 'inferred' });
  }
  let added = 0;
  for (const candidate of candidates) {
    if (added >= MAX_SUGGESTED_COLORS || result.length >= BRAND_LIMITS.colors) break;
    if (known.has(candidate.hex)) continue;
    known.add(candidate.hex);
    result.push(candidate);
    added++;
  }
  return result;
}

function logo(research: CompanyResearch, saved: string | null): SuggestedText {
  const candidate = research.visual.logoCandidates.find((url) => url.length <= BRAND_LIMITS.logoUrl) ?? null;
  const suggested: SuggestedText = candidate
    ? { value: candidate, source: 'website', confidence: 0.6, evidence: null }
    : EMPTY;
  // A saved logo is kept: the found image is only offered when there is none.
  if (saved) return { value: saved, source: 'existing', confidence: 1, evidence: null };
  return suggested;
}

// -----------------------------------------------------------------------------
// Entry point
// -----------------------------------------------------------------------------

export function validateExtraction(raw: unknown, research: CompanyResearch, existing: ExistingBrand): BrandSuggestion {
  const parsed = modelOutputSchema.safeParse(raw);
  if (!parsed.success) throw new ExtractionError('invalid_output');
  const output = parsed.data;

  const corpora: Corpora = {
    website: normalizeForMatch(buildWebsiteCorpus(research)),
    user: normalizeForMatch(research.userNotes ?? ''),
  };
  const { organization, profile } = existing;
  const persona = output.brand.persona;

  const warnings = cleanList(output.warnings.map((warning) => warning.slice(0, 200))).slice(0, 5);
  if (research.instagram) {
    warnings.push(
      `Não conseguimos acessar o conteúdo do Instagram @${research.instagram.handle}; ele foi registrado apenas como informação fornecida por você.`,
    );
  }
  const serviceNames = [...output.services.map((service) => service.name), ...existing.services.map((service) => service.name)];
  let segment = text(output.company.segment, ORGANIZATION_LIMITS.segment, corpora);
  if (segment.value && !isSegmentLike(segment.value, serviceNames)) {
    segment = EMPTY;
    warnings.push(
      organization.segment?.trim()
        ? 'A sugestão de segmento descrevia serviços, não o ramo da empresa; mantivemos o segmento já cadastrado.'
        : 'A sugestão de segmento descrevia serviços, não o ramo da empresa; informe o segmento em poucas palavras (ex.: Agência de marketing digital).',
    );
  }
  if (research.website.failures.length > 0) {
    warnings.push('Algumas páginas do site não puderam ser lidas; a análise usou apenas o que foi acessado.');
  }

  return {
    company: {
      name: withExisting(text(output.company.name, ORGANIZATION_LIMITS.name, corpora, { factOnly: true }), organization.name),
      segment: withExisting(segment, organization.segment),
      city: withExisting(text(output.company.city, ORGANIZATION_LIMITS.city, corpora, { factOnly: true }), organization.city),
      description: withExisting(
        text(output.company.description, ORGANIZATION_LIMITS.description, corpora),
        organization.description,
      ),
    },
    brand: {
      toneOfVoice: withExisting(text(output.brand.toneOfVoice, BRAND_LIMITS.toneOfVoice, corpora), profile.toneOfVoice),
      audience: withExisting(text(output.brand.audience, BRAND_LIMITS.audience, corpora), profile.audience),
      context: withExisting(text(output.brand.context, BRAND_LIMITS.context, corpora), profile.context),
      persona: {
        name: withExisting(text(persona.name, BRAND_LIMITS.personaName, corpora), profile.persona.name),
        description: withExisting(
          text(persona.description, BRAND_LIMITS.personaDescription, corpora),
          profile.persona.description,
        ),
        pains: mergeItems(profile.persona.pains, items(persona.pains, BRAND_LIMITS.personaItems, corpora), BRAND_LIMITS.personaItems.items),
        desires: mergeItems(
          profile.persona.desires,
          items(persona.desires, BRAND_LIMITS.personaItems, corpora),
          BRAND_LIMITS.personaItems.items,
        ),
      },
      objectives: mergeItems(
        profile.objectives,
        items(output.brand.objectives, BRAND_LIMITS.objectives, corpora).slice(0, 3),
        BRAND_LIMITS.objectives.items,
      ),
      differentials: mergeItems(
        profile.differentials,
        items(output.brand.differentials, BRAND_LIMITS.differentials, corpora, { factOnly: true }),
        BRAND_LIMITS.differentials.items,
      ),
      forbiddenWords: mergeItems(
        profile.forbiddenWords,
        items(output.brand.forbiddenWords, BRAND_LIMITS.forbiddenWords, corpora, { userOnly: true }),
        BRAND_LIMITS.forbiddenWords.items,
      ),
    },
    services: services(output.services, corpora, existing),
    visualIdentity: { colors: colors(research, profile.colors), logoUrl: logo(research, profile.logoUrl) },
    sources: {
      website: {
        url: research.website.finalUrl,
        pagesRead: research.website.pages.map((page) => page.url),
        pagesFailed: research.website.failures.map((failure) => failure.url),
      },
      instagram: research.instagram,
      userNotes: Boolean(research.userNotes),
    },
    warnings,
  };
}
