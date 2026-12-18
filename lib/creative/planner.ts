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
import { isInformativeSingle, parseStoryScreens } from '@/lib/content/story';
import type { ContentType } from '@/types/domain';
import { CreativeError } from './errors';
import { presetForFormat } from './presets';
import type { CreativePlan, OverlayText } from './types';

/** What the planner reads of a content item. */
export type PlannableContent = { format: ContentType | string; title: string; cta: string | null; script?: string | null };

/** Longest text that still reads on a phone screen. */
export const OVERLAY_LIMITS = { headline: 90, body: 200, cta: 48 } as const;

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
 * A headline past the overlay limit is split, never dropped: the first
 * sentence (or the words that fit) stays the headline and the rest becomes
 * the body, so the reviewed text still reaches the image whole. Only a
 * single word longer than the limit cannot be drawn.
 */
function splitLongHeadline(text: string, fallbacks: string[]): { headline: string | null; body: string | null } {
  if (text.length <= OVERLAY_LIMITS.headline) return { headline: text, body: null };
  const sentence = text.match(/^.*?[.!?:](?=\s|$)/)?.[0];
  const cut = text.lastIndexOf(' ', OVERLAY_LIMITS.headline);
  const head = sentence && sentence.length <= OVERLAY_LIMITS.headline ? sentence : cut > 0 ? text.slice(0, cut) : '';
  const rest = clean(text.slice(head.length));
  if (!head || !rest) {
    fallbacks.push('headline_too_long');
    return { headline: null, body: null };
  }
  fallbacks.push('headline_split');
  return { headline: head, body: rest };
}

/**
 * A body past the overlay limit keeps its complete sentences that fit
 * (word boundary + ellipsis when even the first sentence is too long),
 * instead of leaving the frame with the headline alone.
 */
function fitBody(text: string, fallbacks: string[]): string {
  if (text.length <= OVERLAY_LIMITS.body) return text;
  fallbacks.push('body_truncated');
  const sentences = text.slice(0, OVERLAY_LIMITS.body).match(/^[\s\S]*[.!?](?=\s|$)/)?.[0];
  if (sentences) return sentences;
  const cut = text.lastIndexOf(' ', OVERLAY_LIMITS.body - 1);
  return `${cut > 0 ? text.slice(0, cut) : text.slice(0, OVERLAY_LIMITS.body - 1)}…`;
}

/**
 * Fingerprint of the content text a creative is composed with (format, title,
 * CTA). When the content's fingerprint differs from the creative's
 * source_fingerprint, the text on the image is out of date.
 */
export function creativeFingerprint(content: PlannableContent): string {
  // A story sequence and a single informative screen are composed from their
  // script text, so it is part of the fingerprint. A legacy short
  // single-screen story keeps the old fingerprint: creatives approved before
  // these formats do not go stale by this change alone.
  const screens = content.format === 'story' ? parseStoryScreens(content.script) : [];
  const fromScript = screens.length > 1 || (content.format === 'story' && isInformativeSingle(content.script));
  const key = fromScript
    ? JSON.stringify([content.format, clean(content.title), clean(content.cta), screens.map(clean)])
    : JSON.stringify([content.format, clean(content.title), clean(content.cta)]);
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export function planCreative(content: PlannableContent, context: BrandContext): CreativePlan {
  const preset = presetForFormat(content.format);
  if (!preset) throw new CreativeError('unsupported_format');

  const fallbacks: string[] = [];
  const guard = createClaimGuard(context);

  let headline: string | null = withoutEmoji(clean(content.title) || null, fallbacks, 'headline_emoji_removed');
  let headlineBody: string | null = null;
  if (headline && guard.unsupported(headline).length > 0) {
    headline = null;
    fallbacks.push('headline_claim_removed');
  } else if (headline) {
    ({ headline, body: headlineBody } = splitLongHeadline(headline, fallbacks));
  }

  let cta: string | null = withoutEmoji(clean(content.cta) || null, fallbacks, 'cta_emoji_removed');
  if (cta && guard.unsupported(cta).length > 0) {
    cta = null;
    fallbacks.push('cta_claim_removed');
  } else if (cta && cta.length > OVERLAY_LIMITS.cta) {
    cta = null;
    fallbacks.push('cta_too_long');
  }
  // A CTA alone (no headline) is not an overlay this engine draws. Story
  // frames gate their CTA pill on the frame headline below instead.
  if (!headline && content.format !== 'story') cta = null;

  // Story sequence: one frame per screen, each with its own generated image.
  // A single informative screen is one such frame. The first line of a screen
  // headline, the rest is the body; the CTA pill closes the story (last
  // frame only). Each screen passes the same claims/length checks as a
  // headline — a screen with an unsupported claim loses its text (fallback
  // recorded), never the sequence; a long screen is split headline/body.
  // A legacy short single screen keeps the title overlay.
  const screens = content.format === 'story' ? parseStoryScreens(content.script) : [];
  const framesFromScript = screens.length > 1 || (content.format === 'story' && isInformativeSingle(content.script));
  let frames: OverlayText[];
  if (framesFromScript) {
    frames = screens.map((screen, index) => {
      const [first, ...rest] = screen.split('\n');
      let frameHeadline: string | null = withoutEmoji(clean(first) || null, fallbacks, 'headline_emoji_removed');
      let splitBody: string | null = null;
      if (frameHeadline && guard.unsupported(frameHeadline).length > 0) {
        frameHeadline = null;
        fallbacks.push('headline_claim_removed');
      } else if (frameHeadline) {
        ({ headline: frameHeadline, body: splitBody } = splitLongHeadline(frameHeadline, fallbacks));
      }
      let body: string | null = withoutEmoji(clean([splitBody, ...rest].filter(Boolean).join(' ')) || null, fallbacks, 'body_emoji_removed');
      if (body && guard.unsupported(body).length > 0) {
        body = null;
        fallbacks.push('body_claim_removed');
      } else if (body) {
        body = fitBody(body, fallbacks);
      }
      if (!frameHeadline) body = null;
      return { headline: frameHeadline, body, cta: index === screens.length - 1 && frameHeadline ? cta : null };
    });
    headline = frames[0].headline;
    cta = frames[frames.length - 1].cta;
  } else {
    if (!headline) cta = null;
    frames = [{ headline, body: headline ? headlineBody : null, cta }];
  }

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
    overlay: frames[0],
    frames,
    framesFromScript,
    brandColors,
    logoUrl,
    fallbacks,
    fingerprint: creativeFingerprint(content),
  };
}
