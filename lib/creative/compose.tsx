// Composition: base image (generated without text or logo) → final creative.
//
//  1. base: the generated image normalized to the preset size, sRGB JPEG —
//     stored as is, so text and logo can be applied again later without a
//     new (paid) generation;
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
import type { CreativeBrief } from './types';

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
  const ratio = text.length <= 28 ? 0.088 : text.length <= 50 ? 0.072 : text.length <= 70 ? 0.062 : 0.054;
  return Math.round(width * ratio);
}

function overlayElement(brief: CreativeBrief) {
  const preset = CREATIVE_PRESETS[brief.preset];
  const { width, height } = preset;
  const { position, headline, cta } = brief.textOverlay;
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
async function renderOverlay(brief: CreativeBrief): Promise<Buffer> {
  const { width, height } = CREATIVE_PRESETS[brief.preset];
  const response = new ImageResponse(overlayElement(brief), { width, height, fonts: await loadFonts() });
  return Buffer.from(await response.arrayBuffer());
}

/** Logo scaled to fit its box, on a plate when it is transparent; with its placement. */
async function placeLogo(logo: Buffer, brief: CreativeBrief): Promise<OverlayOptions> {
  const preset = CREATIVE_PRESETS[brief.preset];
  const { width, height } = preset;
  const boxW = Math.round(width * 0.2);
  const boxH = Math.round(height * (preset.aspectRatio === '9:16' ? 0.06 : 0.085));
  const pad = Math.round(width * 0.018);

  const scaled = await sharp(logo).rotate().ensureAlpha().resize({ width: boxW, height: boxH, fit: 'inside', withoutEnlargement: false }).png().toBuffer({ resolveWithObject: true });
  const { width: logoW, height: logoH } = scaled.info;

  // Average color of the visible pixels decides the plate (dark logo → light plate, and vice versa).
  const { data, info } = await sharp(scaled.data).raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  let count = 0;
  let transparent = 0;
  for (let index = 0; index < data.length; index += info.channels) {
    const alpha = data[index + 3];
    if (alpha < 250) transparent++;
    if (alpha < 128) continue;
    sum += luminance([data[index], data[index + 1], data[index + 2]]);
    count++;
  }
  const hasTransparency = transparent > (data.length / info.channels) * 0.05;
  const light = count > 0 && sum / count > 0.6;

  let input = scaled.data;
  let plateW = logoW;
  let plateH = logoH;
  if (hasTransparency) {
    plateW = logoW + pad * 2;
    plateH = logoH + pad * 2;
    const fill = light ? 'rgba(17,17,20,0.78)' : 'rgba(255,255,255,0.92)';
    const plate = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${plateW}" height="${plateH}"><rect width="${plateW}" height="${plateH}" rx="${Math.round(pad * 1.2)}" fill="${fill}"/></svg>`,
    );
    input = await sharp(plate).composite([{ input: scaled.data, left: pad, top: pad }]).png().toBuffer();
  }

  // Away from the text: text at the bottom → logo at the top, and vice versa. Stories keep clear of Instagram's bars.
  const margin = Math.round(width * 0.05);
  const left = width - plateW - margin;
  const story = preset.aspectRatio === '9:16';
  const textAtTop = brief.textOverlay.mode !== 'none' && brief.textOverlay.position === 'top';
  const top = textAtTop
    ? Math.round(height * (story ? 0.8 : 0.95)) - plateH
    : Math.round(height * (story ? 0.14 : 0)) + (story ? 0 : margin);
  return { input, left, top };
}

export type ComposedCreative = { final: Buffer; base: Buffer; preview: Buffer; width: number; height: number; byteSize: number };

/**
 * Builds the files of a version. `image` is the generated image (any format
 * sharp reads); `logo` is the organization's logo file, or null.
 */
export async function composeCreative({ image, brief, logo }: { image: Buffer; brief: CreativeBrief; logo: Buffer | null }): Promise<ComposedCreative> {
  const { width, height } = CREATIVE_PRESETS[brief.preset];

  const base = await sharp(image)
    .rotate()
    .resize(width, height, { fit: 'cover', position: 'attention' })
    .toColourspace('srgb')
    .jpeg({ quality: 92 })
    .toBuffer();

  const layers: OverlayOptions[] = [];
  if (brief.textOverlay.mode !== 'none' && brief.textOverlay.headline) layers.push({ input: await renderOverlay(brief), left: 0, top: 0 });
  if (logo && brief.logoUsage === 'corner') layers.push(await placeLogo(logo, brief));

  const final = await sharp(base)
    .composite(layers)
    .toColourspace('srgb')
    .withIccProfile('srgb')
    .jpeg({ quality: FINAL_QUALITY, chromaSubsampling: '4:4:4' })
    .toBuffer();
  const preview = await sharp(final).resize({ width: PREVIEW_WIDTH }).jpeg({ quality: 80 }).toBuffer();

  return { final, base, preview, width, height, byteSize: final.length };
}
