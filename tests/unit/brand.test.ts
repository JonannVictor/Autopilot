import { describe, expect, it } from 'vitest';
import { buildBrandContext, type BrandContextSource } from '@/lib/brand/context';
import { BRAND_LIMITS } from '@/lib/brand/limits';
import { EMPTY_BRAND_PROFILE, parseColors, parsePersona, toBrandProfile } from '@/lib/brand/repository';
import type { BrandProfileRow } from '@/lib/brand/types';
import { isHttpsUrl } from '@/lib/brand/url';
import {
  cleanList,
  parseBrandBrainForm,
  parsePrice,
  parseServiceForm,
  parseServiceIdForm,
  parseServiceStatusForm,
} from '@/lib/brand/validation';
import { canEditBrand } from '@/lib/organization/roles';

const SERVICE_ID = '6f1c2b1e-8a4d-4c1e-9a53-2b8f0c7d9e10';

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) data.append(key, item);
  }
  return data;
}

const validBrand = {
  name: 'Empresa Teste',
  segment: 'Tecnologia',
  city: 'Recife',
  description: 'Faz sites.',
  tone_of_voice: 'Próximo',
  audience: 'Pequenas empresas',
  persona_name: 'Ana',
  persona_description: 'Dona de clínica',
  persona_pains: ['Sem tempo', ''],
  persona_desires: ['Mais clientes'],
  objectives: ['Vendas', 'vendas', '  Autoridade  ', ''],
  differentials: ['Atendimento rápido'],
  forbidden_words: ['barato'],
  brand_context: 'Fundada em 2020.',
  color_hex: ['#8b5cf6'],
  color_name: ['primária'],
  logo_url: 'https://cdn.example.com/logo.png',
};

describe('parseBrandBrainForm', () => {
  it('accepts a valid form and normalizes it', () => {
    const result = parseBrandBrainForm(form(validBrand));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.organization).toEqual({
      name: 'Empresa Teste',
      segment: 'Tecnologia',
      city: 'Recife',
      description: 'Faz sites.',
    });
    expect(result.profile).toEqual({
      toneOfVoice: 'Próximo',
      audience: 'Pequenas empresas',
      context: 'Fundada em 2020.',
      logoUrl: 'https://cdn.example.com/logo.png',
      persona: { name: 'Ana', description: 'Dona de clínica', pains: ['Sem tempo'], desires: ['Mais clientes'] },
      // empty and case-insensitive duplicates dropped, order kept
      objectives: ['Vendas', 'Autoridade'],
      differentials: ['Atendimento rápido'],
      forbiddenWords: ['barato'],
      colors: [{ hex: '#8B5CF6', name: 'primária' }],
    });
  });

  it('stores empty optional fields as null / empty lists', () => {
    const result = parseBrandBrainForm(
      form({ name: 'Empresa', segment: 'S', city: 'C', description: 'D', tone_of_voice: '  ', logo_url: '' }),
    );
    expect(result.ok && result.profile).toMatchObject({
      toneOfVoice: null,
      audience: null,
      context: null,
      logoUrl: null,
      objectives: [],
      colors: [],
    });
  });

  it('requires the organization fields', () => {
    const result = parseBrandBrainForm(form({ ...validBrand, name: ' ', segment: '' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.name).toBeDefined();
    expect(result.fieldErrors.segment).toBe('Informe o segmento.');
  });

  it.each([
    ['javascript:alert(1)'],
    ['http://example.com/logo.png'],
    ['ftp://example.com/logo.png'],
    ['https://'],
    ['https://localhost/logo.png'],
    ['https://user:pass@example.com/logo.png'],
    ['https://example.com/a logo.png'],
    ['logo.png'],
  ])('rejects the logo URL %j', (logo_url) => {
    const result = parseBrandBrainForm(form({ ...validBrand, logo_url }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.fieldErrors.logo_url).toBe('Informe uma URL válida começando com https://.');
  });

  it.each([['#fff'], ['8b5cf6'], ['#GGGGGG'], ['#8b5cf6ff'], ['red']])('rejects the color %j', (hex) => {
    const result = parseBrandBrainForm(form({ ...validBrand, color_hex: [hex], color_name: [''] }));
    expect(!result.ok && result.fieldErrors.colors).toBe('Cor inválida: use o formato #RRGGBB.');
  });

  it('rejects mismatched color fields', () => {
    const result = parseBrandBrainForm(form({ ...validBrand, color_hex: ['#000000', '#FFFFFF'], color_name: ['a'] }));
    expect(!result.ok && result.fieldErrors.colors).toBe('Cores inválidas.');
  });

  it('rejects oversized text fields', () => {
    const result = parseBrandBrainForm(
      form({
        ...validBrand,
        tone_of_voice: 'a'.repeat(BRAND_LIMITS.toneOfVoice + 1),
        brand_context: 'a'.repeat(BRAND_LIMITS.context + 1),
        persona_name: 'a'.repeat(BRAND_LIMITS.personaName + 1),
        description: 'a'.repeat(1001),
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.tone_of_voice).toBe(`Máximo de ${BRAND_LIMITS.toneOfVoice} caracteres.`);
    expect(result.fieldErrors.brand_context).toBe(`Máximo de ${BRAND_LIMITS.context} caracteres.`);
    expect(result.fieldErrors.persona_name).toBeDefined();
    expect(result.fieldErrors.description).toBe('Máximo de 1000 caracteres.');
  });

  it('rejects too many items and oversized items in lists', () => {
    const tooMany = Array.from({ length: BRAND_LIMITS.objectives.items + 1 }, (_, i) => `Objetivo ${i}`);
    const result = parseBrandBrainForm(
      form({
        ...validBrand,
        objectives: tooMany,
        differentials: ['a'.repeat(BRAND_LIMITS.differentials.length + 1)],
        color_hex: Array(BRAND_LIMITS.colors + 1).fill('#000000'),
        color_name: Array(BRAND_LIMITS.colors + 1).fill(''),
      }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.objectives).toBe(`Máximo de ${BRAND_LIMITS.objectives.items} itens.`);
    expect(result.fieldErrors.differentials).toBe(
      `Cada item pode ter no máximo ${BRAND_LIMITS.differentials.length} caracteres.`,
    );
    expect(result.fieldErrors.colors).toBe(`Máximo de ${BRAND_LIMITS.colors} cores.`);
  });

  it('counts the limit after removing duplicates', () => {
    const repeated = Array(BRAND_LIMITS.objectives.items + 5).fill('Vendas');
    const result = parseBrandBrainForm(form({ ...validBrand, objectives: repeated }));
    expect(result.ok && result.profile.objectives).toEqual(['Vendas']);
  });

  it('ignores an organization_id sent by the browser', () => {
    const result = parseBrandBrainForm(form({ ...validBrand, organization_id: 'someone-else' }));
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toContain('someone-else');
  });
});

describe('cleanList', () => {
  it('trims, collapses spaces and drops empty / duplicate items', () => {
    expect(cleanList(['  a  b ', 'A B', '', '   ', 'c'])).toEqual(['a b', 'c']);
  });
});

describe('isHttpsUrl', () => {
  it('accepts https URLs with a real hostname', () => {
    expect(isHttpsUrl('https://hineni.com.br/logo.svg')).toBe(true);
    expect(isHttpsUrl('https://cdn.example.com/a/b.png?v=2')).toBe(true);
  });
});

describe('parsePrice', () => {
  it.each([
    ['', null],
    ['   ', null],
    ['1500', 1500],
    ['1500.5', 1500.5],
    ['1500,50', 1500.5],
    ['1.500,00', 1500],
    ['1.500', 1500],
    ['1.50', 1.5],
    ['R$ 99,90', 99.9],
    ['0', 0],
    ['9999999999,99', 9_999_999_999.99],
  ])('%j → %j', (raw, expected) => expect(parsePrice(raw)).toBe(expected));

  it.each([['-10'], ['abc'], ['10,999'], ['1e5'], ['99999999999'], ['1,2,3'], ['NaN'], ['Infinity']])(
    'rejects %j',
    (raw) => expect(parsePrice(raw)).toBeUndefined(),
  );
});

describe('service forms', () => {
  it('parses a new service', () => {
    const result = parseServiceForm(
      form({ name: '  Site   institucional ', description: '', price: '2.500,00', active: 'on' }),
      { withId: false },
    );
    expect(result).toEqual({
      ok: true,
      data: { id: null, input: { name: 'Site institucional', description: null, price: 2500, active: true } },
    });
  });

  it('an unchecked "active" checkbox means inactive; empty price means not applicable', () => {
    const result = parseServiceForm(form({ name: 'Consultoria', price: '' }), { withId: false });
    expect(result.ok && result.data.input).toMatchObject({ active: false, price: null });
  });

  it('rejects invalid values', () => {
    const result = parseServiceForm(
      form({ name: '', description: 'a'.repeat(BRAND_LIMITS.serviceDescription + 1), price: '-5' }),
      { withId: false },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.name).toBe('Informe o nome do serviço.');
    expect(result.fieldErrors.description).toBe(`Máximo de ${BRAND_LIMITS.serviceDescription} caracteres.`);
    expect(result.fieldErrors.price).toMatch(/^Preço inválido/);
  });

  it('rejects a service name above the database limit', () => {
    const result = parseServiceForm(form({ name: 'a'.repeat(BRAND_LIMITS.serviceName + 1) }), { withId: false });
    expect(!result.ok && result.fieldErrors.name).toBe(`Máximo de ${BRAND_LIMITS.serviceName} caracteres.`);
  });

  it('editing requires a valid service id', () => {
    expect(parseServiceForm(form({ id: 'not-a-uuid', name: 'X' }), { withId: true })).toEqual({
      ok: false,
      fieldErrors: { id: 'Serviço inválido.' },
    });
    const ok = parseServiceForm(form({ id: SERVICE_ID, name: 'X' }), { withId: true });
    expect(ok.ok && ok.data.id).toBe(SERVICE_ID);
  });

  it('status and delete forms validate id and target state', () => {
    expect(parseServiceStatusForm(form({ id: SERVICE_ID, active: 'false' }))).toEqual({
      ok: true,
      data: { id: SERVICE_ID, active: false },
    });
    expect(parseServiceStatusForm(form({ id: SERVICE_ID, active: 'yes' })).ok).toBe(false);
    expect(parseServiceIdForm(form({ id: "1' or '1'='1" })).ok).toBe(false);
    expect(parseServiceIdForm(form({}))).toEqual({ ok: false, fieldErrors: { id: 'Serviço inválido.' } });
  });
});

describe('brand profile rows → domain', () => {
  it('parses persona and colors tolerantly', () => {
    expect(parsePersona({ name: 'Ana', pains: ['a', 1, null], extra: true })).toEqual({
      name: 'Ana',
      description: '',
      pains: ['a'],
      desires: [],
    });
    expect(parsePersona([])).toEqual(EMPTY_BRAND_PROFILE.persona);
    expect(parseColors([{ hex: '#000000' }, { name: 'sem hex' }, 'x'])).toEqual([{ hex: '#000000', name: '' }]);
    expect(parseColors({})).toEqual([]);
  });

  it('a missing profile is the empty profile', () => {
    expect(toBrandProfile(null)).toEqual(EMPTY_BRAND_PROFILE);
  });

  it('maps the row columns', () => {
    const row: BrandProfileRow = {
      id: 'bp',
      organization_id: 'org',
      tone_of_voice: 'Direto',
      audience: 'PMEs',
      objectives: ['Vendas'],
      persona: { name: 'Ana', description: '', pains: [], desires: [] },
      differentials: ['Rápido'],
      forbidden_words: ['barato'],
      brand_context: 'Contexto',
      colors: [{ hex: '#111111', name: 'fundo' }],
      logo_url: 'https://x.com/l.png',
      created_at: '',
      updated_at: '',
    };
    expect(toBrandProfile(row)).toEqual({
      toneOfVoice: 'Direto',
      audience: 'PMEs',
      persona: { name: 'Ana', description: '', pains: [], desires: [] },
      differentials: ['Rápido'],
      forbiddenWords: ['barato'],
      context: 'Contexto',
      objectives: ['Vendas'],
      colors: [{ hex: '#111111', name: 'fundo' }],
      logoUrl: 'https://x.com/l.png',
    });
  });
});

describe('buildBrandContext', () => {
  const source: BrandContextSource = {
    organization: { id: 'org-1', name: 'Empresa', segment: 'Tecnologia', city: '', description: 'Faz sites.' },
    profile: { ...EMPTY_BRAND_PROFILE, audience: 'PMEs', objectives: ['Vendas'] },
    services: [
      { id: 's1', name: 'Sites', description: null, price: 1500, active: true },
      { id: 's2', name: 'Descontinuado', description: 'antigo', price: null, active: false },
    ],
    settings: { autonomy_level: 'assisted', posting_frequency: { posts: 5, stories: 2, reels: 0 } },
  };

  it('includes only active services', () => {
    const context = buildBrandContext(source);
    expect(context.services).toEqual([{ id: 's1', name: 'Sites', description: null, price: 1500 }]);
  });

  it('keeps missing data empty instead of inventing it', () => {
    const context = buildBrandContext(source);
    expect(context.organization).toEqual({
      id: 'org-1',
      name: 'Empresa',
      segment: 'Tecnologia',
      city: null,
      description: 'Faz sites.',
    });
    expect(context.brand.toneOfVoice).toBeNull();
    expect(context.brand.persona).toBeNull();
    expect(context.brand.visualIdentity).toEqual({ colors: [], logoUrl: null });
  });

  it('reads settings, falling back to the database defaults for bad values', () => {
    expect(buildBrandContext(source).settings).toEqual({
      autonomyLevel: 'assisted',
      postingFrequency: { posts: 5, stories: 2, reels: 0 },
    });
    const broken = buildBrandContext({
      ...source,
      settings: { autonomy_level: 'weird', posting_frequency: { posts: -1, stories: 'x', reels: 2 } },
    });
    expect(broken.settings).toEqual({ autonomyLevel: 'assisted', postingFrequency: { posts: 3, stories: 4, reels: 2 } });
    expect(buildBrandContext({ ...source, settings: null }).settings.postingFrequency).toEqual({
      posts: 3,
      stories: 4,
      reels: 1,
    });
  });

  it('reports completeness', () => {
    const context = buildBrandContext(source);
    expect(context.completeness.missing).toEqual([
      'toneOfVoice',
      'persona',
      'differentials',
      'colors',
      'logo',
      'context',
    ]);
    expect(context.completeness.score).toBe(40);

    const noActive = buildBrandContext({ ...source, services: [source.services[1]] });
    expect(noActive.completeness.missing).toContain('services');
  });
});

describe('canEditBrand', () => {
  it.each([
    ['owner', true],
    ['admin', true],
    ['member', false],
  ] as const)('%s → %s', (role, expected) => expect(canEditBrand(role)).toBe(expected));
});
