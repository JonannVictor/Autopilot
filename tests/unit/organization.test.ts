import { describe, expect, it } from 'vitest';
import {
  pickCurrentMembership,
  slugify,
  type Organization,
  type OrganizationMembership,
} from '@/lib/organization/repository';

function org(id: string, name: string): Organization {
  return {
    id,
    name,
    slug: slugify(name),
    segment: null,
    city: null,
    description: null,
    plan: 'free',
    created_by: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

const own: OrganizationMembership = { organization: org('org-own', 'Hineni Agency'), role: 'owner' };
const client: OrganizationMembership = { organization: org('org-client', 'Cliente'), role: 'member' };

describe('pickCurrentMembership', () => {
  it('returns null for a user without organizations', () => {
    expect(pickCurrentMembership([], 'org-own')).toBeNull();
  });

  it('defaults to the first (oldest) membership', () => {
    expect(pickCurrentMembership([own, client])).toBe(own);
  });

  it('honors a preference for an organization the user belongs to, with its role', () => {
    const current = pickCurrentMembership([own, client], 'org-client');
    expect(current?.organization.id).toBe('org-client');
    expect(current?.role).toBe('member');
  });

  it('ignores a preference for an organization the user does not belong to', () => {
    expect(pickCurrentMembership([own], 'org-of-someone-else')).toBe(own);
    expect(pickCurrentMembership([], 'org-of-someone-else')).toBeNull();
  });
});

describe('slugify', () => {
  it.each([
    ['Hineni Agency', 'hineni-agency'],
    ['Clínica São João', 'clinica-sao-joao'],
    ['  --Açaí & Cia!!  ', 'acai-cia'],
    ['!!!', ''],
  ])('%j -> %j', (input, expected) => expect(slugify(input)).toBe(expected));

  it('respects the 64-char limit without a trailing dash', () => {
    const slug = slugify(`${'a'.repeat(63)} b`);
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('always matches the organizations.slug check when non-empty', () => {
    for (const name of ['Hineni Agency', 'Clínica São João', 'A1 B2 C3', 'x'.repeat(200)]) {
      expect(slugify(name)).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});
