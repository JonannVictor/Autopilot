// Creative planner: decides, by code and before any model runs, how a piece of
// content becomes a creative — the preset (format → size), the exact text that
// may go on the image (copied verbatim from the content, never written by a
// model), the brand colors and the logo — and records every neutral fallback.
// Pure (no network, no database).
//
// The text on the image comes from the content the team reviews (title, CTA).
// It still goes through the commercial claims guard of the Content Engine: a
// price, phone, address, hour, number, promotion or guarantee that the Brand
// Brain does not state is never drawn on the image.

import { createHash } from 'node:crypto';
import type { BrandContext } from '@/lib/ai/types';
import { createClaimGuard } from '@/lib/content/claims';
import type { ContentType } from '@/types/domain';
import { CreativeError } from './errors';
import { presetForFormat } from './presets';
import type { CreativePlan } from './types';

/** What the planner reads of a content item. */
export type PlannableContent = { format: ContentType | string; title: string; cta: string | null };

/** Longest text that still reads on a phone screen. */
export const OVERLAY_LIMITS = { headline: 90, cta: 48 } as const;

const HEX = /^#[0-9a-f]{6}$/i;

/** Normalized, unique, valid hex colors ("#abc" → "#aabbcc"). */
export function validBrandColors(colors: { hex: string }[]): string[] {
  const seen = new Set<string>();
  for (const { hex } of colors) {
    let value = hex.trim().toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(value)) value = `#${[...value.slice(1)].map((c) => c + c).join('')}`;
    if (HEX.test(value)) seen.add(value);
  }
  return [...seen];
}

const clean = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();

/** Emoji are not drawn on the image (no emoji font on the server): removed from the overlay only. */
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/u;

function withoutEmoji(value: string | null, fallbacks: string[], code: string): string | null {
  if (!value || !EMOJI.test(value)) return value;
  fallbacks.push(code);
  return clean(value.replace(new RegExp(EMOJI.source, 'gu'), '')) || null;
}

/**
 * Fingerprint of the content text a creative is composed with (format, title,
 * CTA). When the content's fingerprint differs from the creative's
 * source_fingerprint, the text on the image is out of date.
 */
export function creativeFingerprint(content: PlannableContent): string {
  const key = JSON.stringify([content.format, clean(content.title), clean(content.cta)]);
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export function planCreative(content: PlannableContent, context: BrandContext): CreativePlan {
  const preset = presetForFormat(content.format);
  if (!preset) throw new CreativeError('unsupported_format');

  const fallbacks: string[] = [];
  const guard = createClaimGuard(context);

  let headline: string | null = withoutEmoji(clean(content.title) || null, fallbacks, 'headline_emoji_removed');
  if (headline && guard.unsupported(headline).length > 0) {
    headline = null;
    fallbacks.push('headline_claim_removed');
  } else if (headline && headline.length > OVERLAY_LIMITS.headline) {
    headline = null;
    fallbacks.push('headline_too_long');
  }

  let cta: string | null = withoutEmoji(clean(content.cta) || null, fallbacks, 'cta_emoji_removed');
  if (cta && guard.unsupported(cta).length > 0) {
    cta = null;
    fallbacks.push('cta_claim_removed');
  } else if (cta && cta.length > OVERLAY_LIMITS.cta) {
    cta = null;
    fallbacks.push('cta_too_long');
  }
  // A CTA alone (no headline) is not an overlay this engine draws.
  if (!headline) cta = null;

  const brandColors = validBrandColors(context.brand.visualIdentity.colors);
  if (brandColors.length === 0) fallbacks.push('brand_colors_missing');

  const logoUrl = context.brand.visualIdentity.logoUrl;
  if (!logoUrl) fallbacks.push('logo_missing');

  return {
    preset: preset.id,
    format: content.format as ContentType,
    width: preset.width,
    height: preset.height,
    aspectRatio: preset.aspectRatio,
    overlay: { headline, cta },
    brandColors,
    logoUrl,
    fallbacks,
    fingerprint: creativeFingerprint(content),
  };
}
