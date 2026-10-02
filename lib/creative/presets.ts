// Output presets of the Creative Engine: one per content format. The image is
// generated directly at the final size (the Images API accepts these sizes:
// multiples of 16, ratio within 1:3–3:1), so no crop is needed. The final file
// is a JPEG in sRGB, what Instagram publishing accepts (JPEG only, feed 4:5 to
// 1.91:1, story 9:16). Shared by server and UI: no server imports here.

import type { ContentType } from '@/types/domain';

export const CREATIVE_PRESET_IDS = ['feed_portrait', 'story', 'reel_cover'] as const;
export type CreativePresetId = (typeof CREATIVE_PRESET_IDS)[number];

export type CreativePreset = {
  id: CreativePresetId;
  label: string;
  aspectRatio: '4:5' | '9:16';
  width: number;
  height: number;
  /**
   * Where text may go, as fractions of the height: the band at the top or at
   * the bottom of the frame kept calm by the prompt and used by the overlay.
   * Stories and reel covers keep clear of the areas Instagram covers with its
   * own interface (profile bar at the top, reply bar at the bottom).
   */
  textZone: { top: { start: number; end: number }; bottom: { start: number; end: number } };
};

export const CREATIVE_PRESETS: Record<CreativePresetId, CreativePreset> = {
  feed_portrait: {
    id: 'feed_portrait',
    label: 'Post 4:5',
    aspectRatio: '4:5',
    width: 1024,
    height: 1280,
    textZone: { top: { start: 0.05, end: 0.36 }, bottom: { start: 0.64, end: 0.95 } },
  },
  story: {
    id: 'story',
    label: 'Story 9:16',
    aspectRatio: '9:16',
    width: 1008,
    height: 1792,
    textZone: { top: { start: 0.14, end: 0.4 }, bottom: { start: 0.56, end: 0.8 } },
  },
  reel_cover: {
    id: 'reel_cover',
    label: 'Capa de reel 9:16',
    aspectRatio: '9:16',
    width: 1008,
    height: 1792,
    textZone: { top: { start: 0.14, end: 0.4 }, bottom: { start: 0.56, end: 0.8 } },
  },
};

const PRESET_BY_FORMAT: Partial<Record<ContentType, CreativePresetId>> = {
  post: 'feed_portrait',
  story: 'story',
  // Reels are videos: this phase only produces the 9:16 cover image.
  reel: 'reel_cover',
};

/** The preset of a content format, or null when the Creative Engine does not produce it (carousel). */
export function presetForFormat(format: string): CreativePreset | null {
  const id = PRESET_BY_FORMAT[format as ContentType];
  return id ? CREATIVE_PRESETS[id] : null;
}

export function isCreativePreset(value: string): value is CreativePresetId {
  return (CREATIVE_PRESET_IDS as readonly string[]).includes(value);
}
