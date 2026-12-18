// Creative Engine types, in layers like the Content Engine:
//  - persisted row: content_creatives (types/database.ts, migration 0018);
//  - domain: Creative (camelCase, jsonb parsed);
//  - CreativePlan: what code decided before any model runs (preset, exact
//    overlay text, brand colors, logo, fallbacks);
//  - CreativeBrief: the validated visual brief stored with each version;
//  - CreativeView: what a /content card shows of a version (signed URLs).
// No server imports: the /content UI uses these types too.

import type { ImagePurpose, ImageQuality } from '@/lib/ai/image/models';
import type { ContentType } from '@/types/domain';
import type { CreativePresetId } from './presets';

export const CREATIVE_STATUSES = ['generating', 'ready', 'failed', 'approved'] as const;
export type CreativeStatus = (typeof CREATIVE_STATUSES)[number];

/** "Gerar" (standard: fast model) or "Alta qualidade" (high: the higher-quality model). */
export type CreativeQuality = ImagePurpose;

export const BRIEF_STYLES = ['photographic', 'illustration', '3d_render', 'flat_graphic'] as const;
export type BriefStyle = (typeof BRIEF_STYLES)[number];

export const OVERLAY_MODES = ['headline', 'headline_cta', 'none'] as const;
export type OverlayMode = (typeof OVERLAY_MODES)[number];

export type TextPosition = 'top' | 'bottom';

/** Version of the brief format and of the prompts that produce it (content_creatives.brief_version). */
export const BRIEF_VERSION = 1;

/** Text placed on the image, copied verbatim from the content (never written by a model). */
export type OverlayText = { headline: string | null; body: string | null; cta: string | null };

/** What code decides before the model writes the brief. */
export type CreativePlan = {
  preset: CreativePresetId;
  format: ContentType;
  width: number;
  height: number;
  aspectRatio: string;
  /** Candidate overlay text of the first frame (verbatim from the content), after the claims check. */
  overlay: OverlayText;
  /**
   * One overlay per frame: 3 for a story sequence (context, value, question
   * + CTA — one generated image per screen), 1 for everything else.
   */
  frames: OverlayText[];
  /**
   * The frames come from the story script (sequence or single informative
   * screen): the brief must carry them — body included — and always draw
   * them, even when there is only one frame.
   */
  framesFromScript: boolean;
  /** Valid hex colors of the Brand Brain (empty: neutral fallback). */
  brandColors: string[];
  /** The Brand Brain logo URL, when there is one. */
  logoUrl: string | null;
  /** Fallbacks already known (see FALLBACK_LABELS). */
  fallbacks: string[];
  /** Fingerprint of the content text the creative is composed with. */
  fingerprint: string;
};

/** Visual direction of one screen of a story sequence (its own generated image). */
export type FrameScene = { visualConcept: string; subject: string; environment: string; composition: string };

/** The validated visual brief (content_creatives.brief). */
export type CreativeBrief = {
  version: number;
  format: ContentType;
  preset: CreativePresetId;
  aspectRatio: string;
  width: number;
  height: number;
  visualConcept: string;
  subject: string;
  environment: string;
  composition: string;
  mood: string;
  lighting: string;
  style: BriefStyle;
  /** Brand colors to use (subset of the Brand Brain colors); empty = neutral palette. */
  colorPalette: string[];
  textOverlay: { mode: OverlayMode; position: TextPosition; headline: string | null; cta: string | null };
  /**
   * Overlay of every frame of a story written from its script: 3 frames for a
   * sequence, 1 for a single informative screen (absent in briefs written
   * before sequences: those creatives have the single frame of textOverlay).
   */
  frames?: OverlayText[];
  /**
   * Visual direction of every screen of a story sequence, in order: each
   * screen gets its own generated image (different scene, same style,
   * palette, mood and lighting as the brief). Absent in briefs written
   * before per-screen images (those sequences shared one base image) and
   * in single-frame briefs.
   */
  frameScenes?: FrameScene[];
  typographyGuidance: string;
  logoUsage: 'corner' | 'none';
  /**
   * The Brand Brain logo URL when this version was composed (null: the brand had
   * none). A different logo today means the version can be recomposed with it.
   * Absent in briefs written before this field.
   */
  logoSource?: string | null;
  negativeConstraints: string[];
  /** What validation removed or replaced in the model's answer. */
  warnings: string[];
  /** Text model that wrote the brief. */
  writtenBy: { provider: string; model: string } | null;
  /** Set when this version recomposed another one's base image (no new generation). */
  recomposedFrom: { creativeId: string; version: number } | null;
};

export type Creative = {
  id: string;
  organizationId: string;
  contentId: string;
  version: number;
  status: CreativeStatus;
  isCurrent: boolean;
  preset: CreativePresetId;
  width: number | null;
  height: number | null;
  mimeType: string | null;
  storagePath: string | null;
  baseStoragePath: string | null;
  byteSize: number | null;
  provider: string | null;
  model: string | null;
  quality: ImageQuality | null;
  brief: CreativeBrief | null;
  briefVersion: number | null;
  costUsd: number | null;
  durationMs: number | null;
  errorCode: string | null;
  fallbacks: string[];
  sourceFingerprint: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

/** One version as a /content card shows it. URLs are short-lived signed URLs (private bucket). */
export type CreativeView = {
  id: string;
  version: number;
  status: CreativeStatus;
  isCurrent: boolean;
  preset: CreativePresetId;
  width: number | null;
  height: number | null;
  model: string | null;
  quality: ImageQuality | null;
  costUsd: number | null;
  durationMs: number | null;
  errorCode: string | null;
  fallbacks: string[];
  /** The text on the image no longer matches the content (it was edited after). */
  stale: boolean;
  /** The Brand Brain logo changed after this version was composed (recompose to apply it). */
  logoOutdated: boolean;
  recomposedFrom: number | null;
  approvedAt: string | null;
  createdAt: string;
  imageUrl: string | null;
  previewUrl: string | null;
  /** Every frame of the version (1, or the 3 screens of a story sequence), in order. */
  frames: { imageUrl: string | null; previewUrl: string | null }[];
};
