// Settings (weekly frequency): form validation, tolerant parsing, the Brand
// Context carrying the configured values, and who may change them.

import { describe, expect, it } from 'vitest';
import { buildBrandContext } from '@/lib/brand/context';
import { EMPTY_BRAND_PROFILE } from '@/lib/brand/repository';
import { canManageSettings, canWorkOnContentDrafts } from '@/lib/organization/roles';
import { DEFAULT_POSTING_FREQUENCY, FREQUENCY_LIMITS, parsePostingFrequency, weeklyTotal } from '@/lib/settings/frequency';
import { parseSettingsForm } from '@/lib/settings/validation';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

describe('parseSettingsForm', () => {
  it('accepts integers within the limits', () => {
    expect(parseSettingsForm(form({ posts: '5', stories: ' 10 ', reels: '0' }))).toEqual({
      ok: true,
      data: { posts: 5, stories: 10, reels: 0 },
    });
    expect(parseSettingsForm(form({ posts: '7', stories: '14', reels: '7' }))).toMatchObject({ ok: true, data: FREQUENCY_LIMITS });
  });

  it('rejects values above the limits, negatives, decimals, text and missing fields', () => {
    const result = parseSettingsForm(form({ posts: '8', stories: '-1', reels: '1.5' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.posts).toContain('0 a 7');
    expect(result.fieldErrors.stories).toContain('0 a 14');
    expect(result.fieldErrors.reels).toContain('0 a 7');

    const text = parseSettingsForm(form({ posts: 'três', stories: '', reels: '1e1' }));
    expect(text.ok).toBe(false);
    if (!text.ok) expect(Object.keys(text.fieldErrors).sort()).toEqual(['posts', 'reels', 'stories']);

    expect(parseSettingsForm(new FormData()).ok).toBe(false);
  });

  it('requires at least one piece of content per week', () => {
    const result = parseSettingsForm(form({ posts: '0', stories: '0', reels: '0' }));
    expect(result).toEqual({ ok: false, fieldErrors: { total: 'Planeje pelo menos 1 conteúdo por semana.' } });
  });
});

describe('posting frequency', () => {
  it('parses jsonb tolerantly, falling back per key to the defaults', () => {
    expect(parsePostingFrequency({ posts: 5, stories: 2, reels: 0 })).toEqual({ posts: 5, stories: 2, reels: 0 });
    expect(parsePostingFrequency({ posts: -1, stories: 'x', reels: 2.5 })).toEqual({ posts: 3, stories: 4, reels: 1 });
    expect(parsePostingFrequency(null)).toEqual(DEFAULT_POSTING_FREQUENCY);
    expect(weeklyTotal({ posts: 3, stories: 4, reels: 1 })).toBe(8);
  });

  it('reaches the engines through the Brand Context (what the user configured, not a fixed value)', () => {
    const context = buildBrandContext({
      organization: { id: 'org', name: 'Org', segment: null, city: null, description: null },
      profile: EMPTY_BRAND_PROFILE,
      services: [],
      settings: { autonomy_level: 'assisted', posting_frequency: { posts: 6, stories: 0, reels: 2 } },
    });
    expect(context.settings.postingFrequency).toEqual({ posts: 6, stories: 0, reels: 2 });
  });
});

describe('roles', () => {
  it('only owners and admins change settings (mirrors RLS 0004)', () => {
    expect(canManageSettings('owner')).toBe(true);
    expect(canManageSettings('admin')).toBe(true);
    expect(canManageSettings('member')).toBe(false);
  });

  it('every member works on content drafts (mirrors RLS 0007)', () => {
    expect(canWorkOnContentDrafts('owner')).toBe(true);
    expect(canWorkOnContentDrafts('admin')).toBe(true);
    expect(canWorkOnContentDrafts('member')).toBe(true);
  });
});
