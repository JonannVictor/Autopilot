// Commercial claims guard. Content goes out under the company's name: a price,
// promotion, opening hour, address, contact, result or guarantee that is not
// in the Brand Brain is an invention, even when it "sounds right". The prompt
// forbids them; this check does not trust the prompt:
//  - each detector finds a kind of claim in a text (accents/case ignored);
//  - a claim is supported only when the Brand Brain (organization, brand
//    profile, ACTIVE services with their prices) states the same thing;
//  - inactive services are unsupported too: they are not being sold.
// validate.ts removes the sentences with unsupported claims (or the whole
// piece when the claim is in its title/topic).

import type { BrandContext } from '@/lib/ai/types';
import { foldText } from '@/lib/strategy/validate';

export type ClaimKind = 'price' | 'promotion' | 'schedule' | 'location' | 'contact' | 'result' | 'guarantee' | 'service';

export const CLAIM_LABELS: Record<ClaimKind, string> = {
  price: 'preço',
  promotion: 'promoção ou desconto',
  schedule: 'horário',
  location: 'endereço',
  contact: 'contato',
  result: 'resultado ou número',
  guarantee: 'garantia',
  service: 'serviço inativo',
};

type Detector = {
  kind: ClaimKind;
  pattern: RegExp;
  /** Supported by the Brand Brain? Default: the matched text appears in it. */
  supported?: (match: string, source: BrandSource) => boolean;
};

type BrandSource = { text: string; prices: number[] };

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "R$ 1.500,00" / "150 reais" / "150,90" → 1500 / 150 / 150.9 */
export function parseAmount(match: string): number | null {
  const digits = match.match(/\d[\d.,]*/)?.[0];
  if (!digits) return null;
  let normalized = digits.replace(/[.,]$/, '');
  if (/,\d{1,2}$/.test(normalized)) normalized = normalized.replace(/\./g, '').replace(',', '.');
  else if (/\.\d{1,2}$/.test(normalized) && !/\.\d{3}/.test(normalized)) normalized = normalized.replace(/,/g, '');
  else normalized = normalized.replace(/[.,]/g, '');
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

const inSource = (match: string, source: BrandSource) => source.text.includes(match.trim());

/** Every number of the match appears in the Brand Brain, and so does its noun. */
function numbersAndNounInSource(match: string, source: BrandSource): boolean {
  const numbers = match.match(/\d+(?:[.,]\d+)?/g) ?? [];
  const noun = match.replace(/[\d.,%+]+/g, ' ').replace(/\b(mais|de|do|da|ha|com)\b/g, ' ').trim().split(/\s+/).pop() ?? '';
  return numbers.every((number) => new RegExp(`(^|[^\\d])${escapeRegExp(number)}([^\\d]|$)`).test(source.text)) && (!noun || source.text.includes(noun));
}

// Patterns run on folded text (lowercase, no accents, single spaces).
const DETECTORS: Detector[] = [
  {
    kind: 'price',
    pattern: /r\$ ?\d[\d.,]*|\b\d[\d.,]* ?(?:reais|real)\b|\b\d+ ?x (?:de )?r?\$? ?\d[\d.,]*/g,
    supported: (match, source) => {
      const amount = parseAmount(match.replace(/^\d+ ?x (?:de )?/, ''));
      return amount !== null && source.prices.some((price) => Math.abs(price - amount) < 0.005);
    },
  },
  {
    kind: 'promotion',
    pattern:
      /\b(?:descontos?|promocao|promocoes|promocional|cupom|cupons|gratis|gratuit[oa]s?|brindes?|black friday|leve \d+ pague \d+|\d+ ?% ?off|oferta (?:especial|relampago|exclusiva|imperdivel|por tempo limitado)|condicao especial|condicoes especiais|frete gratis|liquidacao|sem juros|so (?:hoje|esta semana|este mes)|ultimas vagas|vagas limitadas)\b/g,
  },
  {
    kind: 'schedule',
    pattern:
      /\b\d{1,2} ?h(?:\d{2})?\b|\b\d{1,2}:\d{2}\b|\b(?:aberto|abertos|abrimos|funcionamos|atendemos|atendimento)\b(?: [a-z]+){0,3} (?:de |aos |as |ate |nos |no |na |todos os )?(?:segunda|terca|quarta|quinta|sexta|sabados?|domingos?|feriados?|24 ?h)\b/g,
    supported: (match, source) => {
      const time = match.match(/\d{1,2} ?h(?:\d{2})?|\d{1,2}:\d{2}/)?.[0];
      if (time) return source.text.includes(time) || source.text.includes(time.replace(' ', ''));
      const day = match.match(/segunda|terca|quarta|quinta|sexta|sabado|domingo|feriado|24 ?h/)?.[0];
      return Boolean(day && source.text.includes(day));
    },
  },
  {
    kind: 'location',
    pattern:
      // A street needs a number ("na rua" alone is not an address).
      /\b(?:rua|avenida|av\.|alameda|travessa|rodovia|estrada|praca|largo) [a-z][a-z ]{2,40}?,? (?:n[oº°]?\.? ?)?\d+\b|\bcep:? ?\d{5}-?\d{3}\b|\b\d{5}-\d{3}\b|\b(?:shopping|galeria|sala|loja|bloco|andar) \d+\b/g,
    supported: (match, source) => inSource(match.split(' ').slice(0, 3).join(' '), source),
  },
  {
    kind: 'contact',
    pattern:
      /\(?\b\d{2}\)? ?9?\d{4}[- ]?\d{4}\b|https?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com\.br|com|net|org|br)\b|\S+@\S+\.[a-z]{2,}|(?:^|\s)@[a-z0-9_.]{3,}/g,
  },
  {
    kind: 'result',
    pattern:
      /\b\d+(?:[.,]\d+)? ?%|\bmais de \d[\d.]*(?: mil)?(?: [a-z]+)?|(?:^|\s)\+ ?\d[\d.]*(?: mil)?(?: [a-z]+)?|\b\d[\d.]*(?: mil)? (?:clientes|pacientes|alunos|projetos|atendimentos|casos|familias|empresas|procedimentos|avaliacoes|seguidores)\b|\b\d+ anos (?:de (?:experiencia|mercado|historia|atuacao|tradicao))\b|\b(?:ha|desde) \d{1,4} anos?\b|\bdesde (?:19|20)\d{2}\b|\b(?:depoimentos?|antes e depois|nota maxima|5 estrelas|cinco estrelas|clientes satisfeitos|pacientes satisfeitos|lider(?:es)? (?:de|em|no) mercado|referencia (?:em|no|na))\b/g,
    supported: (match, source) => inSource(match, source) || (/\d/.test(match) && numbersAndNounInSource(match, source)),
  },
  {
    kind: 'guarantee',
    pattern:
      /\b(?:garantia|garantias|garantido|garantida|garantidos|garantidas|garantimos|100 ?% (?:seguro|segura|eficaz|garantido|natural|satisfeito)|resultados? (?:imediatos?|garantidos?|permanentes?|definitivos?)|sem (?:nenhum )?risco|risco zero|cura|curar|curamos)\b/g,
  },
];

export type ClaimGuard = {
  /** Unsupported claims in the text (empty: nothing to remove). */
  unsupported(text: string): ClaimKind[];
};

/** The Brand Brain as one folded text + the prices of the active services. */
export function brandSource(context: BrandContext): BrandSource {
  const { organization, brand, services } = context;
  const parts = [
    organization.name,
    organization.segment,
    organization.city,
    organization.description,
    brand.toneOfVoice,
    brand.audience,
    brand.persona ? JSON.stringify(brand.persona) : null,
    ...brand.objectives,
    ...brand.differentials,
    brand.context,
    ...services.flatMap((service) => [service.name, service.description]),
  ];
  return {
    text: foldText(parts.filter(Boolean).join(' \n ')),
    prices: services.map((service) => service.price).filter((price): price is number => typeof price === 'number'),
  };
}

export function createClaimGuard(context: BrandContext, { inactiveServices = [] }: { inactiveServices?: string[] } = {}): ClaimGuard {
  const source = brandSource(context);
  const active = new Set(context.services.map((service) => foldText(service.name)));
  const inactive = inactiveServices
    .map(foldText)
    .filter((name) => name && !active.has(name))
    .map((name) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(name)}($|[^\\p{L}\\p{N}])`, 'u'));

  return {
    unsupported(text) {
      const folded = foldText(text);
      const kinds = new Set<ClaimKind>();
      for (const detector of DETECTORS) {
        for (const match of folded.matchAll(detector.pattern)) {
          const found = match[0].trim();
          const ok = detector.supported ? detector.supported(found, source) : inSource(found, source);
          if (!ok) kinds.add(detector.kind);
        }
      }
      if (inactive.some((pattern) => pattern.test(folded))) kinds.add('service');
      return [...kinds];
    },
  };
}
