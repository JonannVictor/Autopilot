// Instagram catalog: the ONE place that names the Graph API version, the
// permissions, the kinds of media we read insights for and the metrics of
// each. Nothing else in the app spells a metric or a permission of Instagram:
// the adapter, the settings rule and (later) the collection read them here.
// No server imports: the settings view uses the permission names too.
//
// The metric lists are versioned (INSIGHTS_CATALOG.version) and each entry
// records what a REAL call answered (tests/live/instagram-insights.live.test.ts,
// on INSIGHTS_CATALOG.apiVersion) — not only what the documentation lists:
//  - confirmed:   a real call returned a value;
//  - unavailable: a real call answered an error (see `note`);
//  - unverified:  documented, but no real media of that kind was available.
// Re-run the live test when the API version changes and update this file.

/** Graph API version of every versioned call (valid until 2028-07-29). */
export const INSTAGRAM_API_VERSION = 'v25.0';

export const INSTAGRAM_PERMISSIONS = {
  basic: 'instagram_business_basic',
  contentPublish: 'instagram_business_content_publish',
  manageInsights: 'instagram_business_manage_insights',
} as const;

/** What the OAuth asks for (Business Login for Instagram). */
export const INSTAGRAM_SCOPES = [INSTAGRAM_PERMISSIONS.basic, INSTAGRAM_PERMISSIONS.contentPublish, INSTAGRAM_PERMISSIONS.manageInsights] as const;

/** Required to publish: without it the connection is refused. */
export const PUBLISH_PERMISSION = INSTAGRAM_PERMISSIONS.contentPublish;

/** Required to read insights (media and account): optional at connection time. */
export const INSIGHTS_PERMISSION = INSTAGRAM_PERMISSIONS.manageInsights;

/**
 * Kinds of media whose insights we read. Reels and album children are left
 * out: the Autopilot publishes single images (feed and story), and the API has
 * no insights for media inside an album.
 */
export const INSIGHTS_MEDIA_KINDS = ['feed', 'story'] as const;
export type InsightsMediaKind = (typeof INSIGHTS_MEDIA_KINDS)[number];

export type MetricStatus = 'confirmed' | 'unavailable' | 'unverified';
export type MetricSpec = { status: MetricStatus; note?: string; breakdown?: string };

/** The kind of a media from its media_product_type (FEED / STORY; REELS, AD and album children: null). */
export function insightsKindOf(mediaProductType: string | null | undefined): InsightsMediaKind | null {
  if (mediaProductType === 'FEED') return 'feed';
  if (mediaProductType === 'STORY') return 'story';
  return null;
}

export const INSIGHTS_CATALOG = {
  /** Bumped whenever a status below changes. */
  version: '2026-10-05.1',
  apiVersion: INSTAGRAM_API_VERSION,
  /** Day of the real call that set the statuses below (Hineni test account, Standard Access). */
  verifiedAt: '2026-10-05',
  permissions: [INSTAGRAM_PERMISSIONS.basic, INSIGHTS_PERMISSION],

  /** GET /<MEDIA_ID>/insights?metric=… (lifetime values; up to 10 metrics in one request confirmed). */
  media: {
    feed: {
      reach: { status: 'confirmed' },
      views: { status: 'confirmed' },
      likes: { status: 'confirmed' },
      comments: { status: 'confirmed' },
      saved: { status: 'confirmed' },
      shares: { status: 'confirmed' },
      reposts: {
        status: 'unavailable',
        note: 'v25.0, FEED image: HTTP 400, code 100 "does not support the metrics: reposts" (the documentation lists it for FEED).',
      },
      total_interactions: { status: 'confirmed' },
      follows: { status: 'confirmed' },
      profile_visits: { status: 'confirmed' },
      profile_activity: { status: 'confirmed', breakdown: 'action_type', note: 'Total without breakdown; the breakdown is accepted (no keys while the total is 0).' },
    },
    story: {
      reach: { status: 'unverified', note: 'No live story during the spike (stories last 24 h; nothing is published in 4.1).' },
      views: { status: 'unverified' },
      shares: { status: 'unverified' },
      reposts: { status: 'unverified' },
      follows: { status: 'unverified' },
      profile_visits: { status: 'unverified' },
      profile_activity: { status: 'unverified', breakdown: 'action_type' },
      link_clicks: { status: 'unverified' },
      replies: { status: 'unverified' },
      navigation: { status: 'unverified', breakdown: 'story_navigation_action_type' },
    },
  } satisfies Record<InsightsMediaKind, Record<string, MetricSpec>>,

  /** GET /<IG_ID>/insights?metric=…&period=day&metric_type=total_value&since&until (whole days). */
  account: {
    reach: { status: 'confirmed' },
    views: { status: 'confirmed' },
    accounts_engaged: { status: 'confirmed' },
    total_interactions: { status: 'confirmed' },
    likes: { status: 'confirmed' },
    comments: { status: 'confirmed' },
    saves: { status: 'confirmed' },
    shares: { status: 'confirmed' },
    replies: { status: 'confirmed' },
    reposts: { status: 'confirmed' },
    follows_and_unfollows: {
      status: 'confirmed',
      breakdown: 'follow_type',
      note: 'No total: numbers only by breakdown follow_type (FOLLOWER / NON_FOLLOWER).',
    },
    profile_links_taps: { status: 'confirmed' },
  } satisfies Record<string, MetricSpec>,

  /** GET /me?fields=… — the source of the daily follower snapshot (confirmed with 161 followers). */
  accountFields: {
    followers_count: { status: 'confirmed' },
    follows_count: { status: 'confirmed' },
    media_count: { status: 'confirmed' },
  } satisfies Record<string, MetricSpec>,
} as const;

export type FeedMetric = keyof typeof INSIGHTS_CATALOG.media.feed;
export type StoryMetric = keyof typeof INSIGHTS_CATALOG.media.story;
export type MediaMetric = FeedMetric | StoryMetric;
export type AccountMetric = keyof typeof INSIGHTS_CATALOG.account;
export type AccountField = keyof typeof INSIGHTS_CATALOG.accountFields;

/** Metrics of a kind of media, with their spec. */
export function mediaMetricsOf(kind: InsightsMediaKind): [MediaMetric, MetricSpec][] {
  return Object.entries(INSIGHTS_CATALOG.media[kind]) as [MediaMetric, MetricSpec][];
}

/** Metrics a real call confirmed for a kind of media (what a collection may ask for). */
export function confirmedMediaMetrics(kind: InsightsMediaKind): MediaMetric[] {
  return mediaMetricsOf(kind)
    .filter(([, spec]) => spec.status === 'confirmed')
    .map(([name]) => name);
}

export function accountMetrics(): [AccountMetric, MetricSpec][] {
  return Object.entries(INSIGHTS_CATALOG.account) as [AccountMetric, MetricSpec][];
}

export const ACCOUNT_FIELDS = Object.keys(INSIGHTS_CATALOG.accountFields) as AccountField[];

/** Account metrics read as one number each (one combined request): every confirmed one without a breakdown. */
export function accountTotalMetrics(): AccountMetric[] {
  return accountMetrics()
    .filter(([, spec]) => spec.status === 'confirmed' && !spec.breakdown)
    .map(([name]) => name);
}

/**
 * follows_and_unfollows has no total: only numbers by follow_type. The raw
 * breakdown is always stored; `follows` / `unfollows` are filled from it ONLY
 * when `semantics` is 'confirmed' (a real call showed what each key means).
 * Otherwise they stay null — never an invented total.
 */
export const ACCOUNT_FOLLOWS_BREAKDOWN = {
  metric: 'follows_and_unfollows',
  breakdown: 'follow_type',
  semantics: 'unverified' as 'confirmed' | 'unverified',
  /** Key of the breakdown → derived column (used only when confirmed). */
  keys: { follows: 'FOLLOWER', unfollows: 'NON_FOLLOWER' },
  note: 'Documented by Meta as FOLLOWER = accounts that followed, NON_FOLLOWER = accounts that unfollowed or left Instagram; not yet confirmed by a real call.',
} as const satisfies { metric: AccountMetric; breakdown: string; semantics: string; keys: Record<string, string>; note: string };
