import { describe, expect, it } from 'vitest';
import { authErrorMessage, GENERIC_AUTH_ERROR } from '@/lib/auth/errors';
import { normalizeEmail, validateEmail, validateNewPassword, validateSignUp } from '@/lib/auth/validation';
import { normalizeOrganizationInput, validateOrganizationInput } from '@/lib/organization/validation';

describe('auth validation', () => {
  it('normalizes and validates emails', () => {
    expect(normalizeEmail('  Maria@Empresa.COM ')).toBe('maria@empresa.com');
    expect(validateEmail('maria@empresa.com')).toBeUndefined();
    expect(validateEmail('')).toBeDefined();
    expect(validateEmail('maria@')).toBeDefined();
    expect(validateEmail('maria empresa.com')).toBeDefined();
  });

  it('requires a password of at least 8 characters and a matching confirmation', () => {
    expect(validateNewPassword('1234567')).toBeDefined();
    expect(validateNewPassword('12345678')).toBeUndefined();
    expect(validateNewPassword('12345678', '12345679')).toBe('As senhas não conferem.');
    expect(validateNewPassword('x'.repeat(73))).toBeDefined();
  });

  it('validates the sign-up form', () => {
    expect(validateSignUp({ name: 'Ana', email: 'ana@x.com', password: 'senha-forte-1' })).toEqual({});
    expect(Object.keys(validateSignUp({ name: ' ', email: 'x', password: '1' })).sort()).toEqual([
      'email',
      'name',
      'password',
    ]);
  });

  it('maps Supabase error codes to safe messages', () => {
    expect(authErrorMessage({ code: 'invalid_credentials' })).toBe('Email ou senha incorretos.');
    expect(authErrorMessage({ status: 429 })).toMatch(/Muitas tentativas/);
    expect(authErrorMessage({ code: 'something_internal', message: 'db exploded' })).toBe(GENERIC_AUTH_ERROR);
  });
});

describe('organization onboarding validation', () => {
  const valid = { name: 'Hineni Agency', segment: 'Agência digital', city: 'Recife', description: 'Sites e sistemas.' };

  it('accepts a complete form', () => {
    expect(validateOrganizationInput(normalizeOrganizationInput(valid))).toEqual({});
  });

  it('trims and collapses whitespace in the name', () => {
    expect(normalizeOrganizationInput({ ...valid, name: '  Hineni   Agency ' }).name).toBe('Hineni Agency');
  });

  it('requires every field', () => {
    const errors = validateOrganizationInput(normalizeOrganizationInput({ name: ' ', segment: '', city: '', description: '' }));
    expect(Object.keys(errors).sort()).toEqual(['city', 'description', 'name', 'segment']);
  });

  it('enforces length limits', () => {
    const errors = validateOrganizationInput({ ...valid, name: 'x'.repeat(121), description: 'y'.repeat(1001) });
    expect(errors.name).toMatch(/120/);
    expect(errors.description).toMatch(/1000/);
  });
});
