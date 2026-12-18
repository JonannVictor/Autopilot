// Composition: base images (generated without text or logo) → final creative.
//
//  1. bases: the generated images normalized to the preset size, sRGB JPEG —
//     stored as is, so text and logo can be applied again later without a
//     new (paid) generation. A story sequence has one base per screen
//     (different scene each); everything else has one.
//  2. text: the EXACT overlay text of the brief (copied from the content),
//     drawn by next/og (Satori + Resvg) with the bundled DM Sans font into a
//     transparent layer over the text zone of the preset;
//  3. logo: the organization's REAL logo file (never generated), scaled and
//     placed in a corner away from the text, on a plate when it would not
//     stand out on its own;
//  4. final: sharp composites everything into an sRGB JPEG (what Instagram
//     publishing accepts), plus a small preview for the /content list.

import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import sharp, { type OverlayOptions } from 'sharp';
import { CREATIVE_PRESETS } from './presets';
import type { CreativeBrief, OverlayText } from './types';

export const PREVIEW_WIDTH = 540;
const FINAL_QUALITY = 90;
const NEUTRAL_ACCENT = '#f4f4f5';

type FontSpec = { name: string; data: ArrayBuffer; weight: 500 | 700; style: 'normal' };

let fontsPromise: Promise<FontSpec[]> | null = null;

/** DM Sans (OFL, lib/creative/fonts), read once per server instance. */
function loadFonts(): Promise<FontSpec[]> {
  fontsPromise ??= Promise.all(
    ([500, 700] as const).map(async (weight) => {
      const file = await readFile(join(process.cwd(), 'lib', 'creative', 'fonts', `dm-sans-latin-${weight}-normal.woff`));
      const data = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
      return { name: 'DM Sans', data, weight, style: 'normal' as const };
    }),
  ).catch((error) => {
    fontsPromise = null;
    throw error;
  });
  return fontsPromise;
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** WCAG relative luminance (0 black … 1 white). */
export function luminance([r, g, b]: [number, number, number]): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Black or white text, whichever reads better on `hex`. */
export function readableOn(hex: string): '#0b0b0e' | '#ffffff' {
  return luminance(hexToRgb(hex)) > 0.45 ? '#0b0b0e' : '#ffffff';
}

/** Headline size (px) by length: short hooks big, longer titles smaller. */
export function headlineSize(text: string, width: number): number {
  const ratio = text.length <= 28 ? 0.088 : text.length <= 50 ? 0.072 : text.length <= 70 ? 0.062 : text.length <= 90 ? 0.054 : 0.046;
  return Math.round(width * ratio);
}

/** Body size (px) by length, so a long support text still fits the zone. */
export function bodySize(text: string, width: number): number {
  const ratio = text.length <= 120 ? 0.042 : text.length <= 200 ? 0.037 : 0.033;
  return Math.round(width * ratio);
}

function overlayElement(brief: CreativeBrief, frame: OverlayText) {
  const preset = CREATIVE_PRESETS[brief.preset];
  const { width, height } = preset;
  const { position } = brief.textOverlay;
  const { headline, body, cta } = frame;
  const zone = position === 'top' ? preset.textZone.top : preset.textZone.bottom;
  const accent = brief.colorPalette[0] ?? NEUTRAL_ACCENT;
  const pad = Math.round(width * 0.075);
  const size = headlineSize(headline ?? '', width);
  // The scrim darkens the text side of the image (from the frame edge to past the zone) for contrast.
  const scrim =
    position === 'top'
      ? { top: 0, height: Math.round(height * Math.min(1, zone.end + 0.12)), background: 'linear-gradient(to bottom, rgba(0,0,0,0.74), rgba(0,0,0,0.42) 62%, rgba(0,0,0,0))' }
      : { bottom: 0, height: Math.round(height * Math.min(1, 1 - zone.start + 0.12)), background: 'linear-gradient(to top, rgba(0,0,0,0.74), rgba(0,0,0,0.42) 62%, rgba(0,0,0,0))' };

  return (
    <div style={{ width, height, display: 'flex', position: 'relative', fontFamily: 'DM Sans' }}>
      <div style={{ position: 'absolute', left: 0, width, display: 'flex', ...scrim }} />
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: Math.round(height * zone.start),
          width,
          height: Math.round(height * (zone.end - zone.start)),
          padding: `0 ${pad}px`,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: position === 'top' ? 'flex-start' : 'flex-end',
        }}
      >
        <div style={{ width: Math.round(width * 0.09), height: Math.max(6, Math.round(width * 0.009)), borderRadius: 999, background: accent, marginBottom: Math.round(size * 0.45) }} />
        <div style={{ display: 'flex', color: '#ffffff', fontSize: size, fontWeight: 700, lineHeight: 1.1, letterSpacing: '-0.01em' }}>{headline}</div>
        {body && (
          <div style={{ display: 'flex', marginTop: Math.round(size * 0.42), color: 'rgba(255,255,255,0.92)', fontSize: bodySize(body, width), fontWeight: 500, lineHeight: 1.28 }}>
            {body}
          </div>
        )}
        {cta && (
          <div style={{ display: 'flex', marginTop: Math.round(size * 0.5) }}>
            <div
              style={{
                display: 'flex',
                padding: `${Math.round(width * 0.016)}px ${Math.round(width * 0.032)}px`,
                borderRadius: 999,
                background: accent,
                color: readableOn(accent),
                fontSize: Math.round(width * 0.034),
                fontWeight: 500,
              }}
            >
              {cta}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Transparent PNG with the overlay text (and its scrim) at the preset size. */
async function renderOverlay(brief: CreativeBrief, frame: OverlayText): Promise<Buffer> {
  const { width, height } = CREATIVE_PRESETS[brief.preset];
  const response = new ImageResponse(overlayElement(brief, frame), { width, height, fonts: await loadFonts() });
  return Buffer.from(await response.arrayBuffer());
}

/** Logo scaled to fit its box, composited transparently, with its placement. */
async function placeLogo(logo: Buffer, brief: CreativeBrief): Promise<OverlayOptions> {
  const preset = CREATIVE_PRESETS[brief.preset];
  const { width, height } = preset;
  const boxW = Math.round(width * 0.12);
  const boxH = Math.round(height * (preset.aspectRatio === '9:16' ? 0.06 : 0.085));
  const scaled = await sharp(logo).rotate().ensureAlpha().resize({ width: boxW, height: boxH, fit: 'inside', withoutEnlargement: false }).png().toBuffer({ resolveWithObject: true });
  const { width: logoW, height: logoH } = scaled.info;
  const input = scaled.data;

  // Away from the text: text at the bottom → logo at the top, and vice versa. Stories keep clear of Instagram's bars.
  const margin = Math.round(width * 0.05);
  const left = width - logoW - margin;
  const story = preset.aspectRatio === '9:16';
  const textAtTop = brief.textOverlay.mode !== 'none' && brief.textOverlay.position === 'top';
  const top = textAtTop
    ? Math.round(height * 0.95) - logoH
    : Math.round(height * (story ? 0.14 : 0)) + (story ? 0 : margin);
  return { input, left, top };
}

export type ComposedCreative = {
  /** One final image per frame (1, or the screens of a story sequence), in order. */
  finals: Buffer[];
  previews: Buffer[];
  /** One normalized base image per frame, in order (the sequence scenes). */
  bases: Buffer[];
  width: number;
  height: number;
  /** Size of the first final (the file content_creatives.byte_size records). */
  byteSize: number;
};

/**
 * Builds the files of a version. `images` are the generated images, one per
 * frame in order (any format sharp reads; a single image is reused for every
 * frame, as recompositions of older sequences do); `logo` is the
 * organization's logo file, or null.
 */
export async function composeCreative({ images, brief, logo }: { images: Buffer[]; brief: CreativeBrief; logo: Buffer | null }): Promise<ComposedCreative> {
  const { width, height } = CREATIVE_PRESETS[brief.preset];

  // One overlay per frame: a story sequence has one scene (base image) and
  // one text per screen; a single informative screen carries its one frame
  // (headline + body) the same way.
  const frames: OverlayText[] =
    brief.frames && brief.frames.length > 0
      ? brief.frames
      : [{ headline: brief.textOverlay.headline, body: null, cta: brief.textOverlay.cta }];
  const logoLayer = logo && brief.logoUsage === 'corner' ? await placeLogo(logo, brief) : null;

  const bases: Buffer[] = [];
  const finals: Buffer[] = [];
  const previews: Buffer[] = [];
  for (const [index, frame] of frames.entries()) {
    const base = await sharp(images[index] ?? images[0])
      .rotate()
      .resize(width, height, { fit: 'cover', position: 'attention' })
      .toColourspace('srgb')
      .jpeg({ quality: 92 })
      .toBuffer();
    bases.push(base);
    const layers: OverlayOptions[] = [];
    if (brief.textOverlay.mode !== 'none' && frame.headline) layers.push({ input: await renderOverlay(brief, frame), left: 0, top: 0 });
    if (logoLayer) layers.push(logoLayer);
    const final = await sharp(base)
      .composite(layers)
      .toColourspace('srgb')
      .withIccProfile('srgb')
      .jpeg({ quality: FINAL_QUALITY, chromaSubsampling: '4:4:4' })
      .toBuffer();
    finals.push(final);
    previews.push(await sharp(final).resize({ width: PREVIEW_WIDTH }).jpeg({ quality: 80 }).toBuffer());
  }

  return { finals, previews, bases, width, height, byteSize: finals[0].length };
}
