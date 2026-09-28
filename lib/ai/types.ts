import type { BrandColor, BrandPersona } from '@/lib/brand/types';
import type { AutonomyLevel } from '@/types/domain';

/**
 * Everything the AI modules know about one organization, assembled server-side
 * by lib/brand/context.ts from the persisted Brand Brain. Pipeline:
 * Brand Context → Strategy Engine → Content Engine.
 *
 * Only data the organization provided: missing text is null, missing lists are
 * empty. Never filled with invented defaults.
 */
export type BrandContext = {
  organization: {
    id: string;
    name: string;
    segment: string | null;
    city: string | null;
    description: string | null;
  };
  brand: {
    toneOfVoice: string | null;
    audience: string | null;
    /** null when no persona field was filled. */
    persona: BrandPersona | null;
    objectives: string[];
    differentials: string[];
    /** Words and subjects the content must avoid. */
    forbiddenWords: string[];
    /** Free-form extra context about the brand. */
    context: string | null;
    visualIdentity: { colors: BrandColor[]; logoUrl: string | null };
  };
  /** Active services only. `price` is null when not applicable. */
  services: { id: string; name: string; description: string | null; price: number | null }[];
  settings: {
    autonomyLevel: AutonomyLevel;
    postingFrequency: { posts: number; stories: number; reels: number };
  };
  /** How much of the Brand Brain is filled, so engines (and the UI) know what is missing. */
  completeness: { score: number; missing: BrandContextGap[] };
};

export type BrandContextGap =
  | 'description'
  | 'audience'
  | 'toneOfVoice'
  | 'persona'
  | 'objectives'
  | 'differentials'
  | 'services'
  | 'colors'
  | 'logo'
  | 'context';

export type Strategy = {
  objective: string;
  pillars: { name: string; percentage: number }[];
  formats: { post: number; story: number; reel: number };
  weeklyFrequency: { posts: number; stories: number; reels: number };
};

export type GeneratedContent = {
  type: 'post' | 'story' | 'reel';
  title: string;
  caption: string;
  cta: string;
  visualBrief: string;
  reason: string;
};
