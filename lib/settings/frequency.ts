// Weekly posting frequency (organization_settings.posting_frequency): limits,
// defaults and tolerant parsing. Shared by the settings form (client), its
// server validation, the Brand Context and the Content Engine: no server
// imports here. Migration 0014 repeats the limits as a CHECK (equal).

export type PostingFrequency = { posts: number; stories: number; reels: number };

export const FREQUENCY_KEYS = ['posts', 'stories', 'reels'] as const satisfies readonly (keyof PostingFrequency)[];

/** Same defaults as organization_settings (migration 0004). */
export const DEFAULT_POSTING_FREQUENCY: PostingFrequency = { posts: 3, stories: 4, reels: 1 };

/** Per week. Enough for small businesses and small enough to plan a week in one generation. */
export const FREQUENCY_LIMITS: PostingFrequency = { posts: 7, stories: 14, reels: 7 };

/** At least one piece of content per week, or there is nothing to plan. */
export const FREQUENCY_MIN_TOTAL = 1;

export const FREQUENCY_LABELS: Record<keyof PostingFrequency, string> = {
  posts: 'Posts no feed',
  stories: 'Stories',
  reels: 'Reels',
};

export function weeklyTotal(frequency: PostingFrequency): number {
  return frequency.posts + frequency.stories + frequency.reels;
}

/** jsonb → frequency. Invalid or missing values fall back to the default of that key. */
export function parsePostingFrequency(value: unknown): PostingFrequency {
  const source = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const read = (key: keyof PostingFrequency) => {
    const n = source[key];
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : DEFAULT_POSTING_FREQUENCY[key];
  };
  return { posts: read('posts'), stories: read('stories'), reels: read('reels') };
}
