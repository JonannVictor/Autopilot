// What /content shows of each piece's creatives: every version with short-lived
// signed URLs (private bucket; signed with the user's client, so Storage RLS
// applies), whether the text or the logo on the image is out of date, and the "ready to
// publish" checklist. One batch of signed URLs for the whole page.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ContentStatus } from '@/types/domain';
import type { Database } from '@/types/database';
import { creativeFingerprint, type PlannableContent } from './planner';
import { presetForFormat } from './presets';
import { publishingReadiness, type PublishingReadiness } from './readiness';
import { isStaleGeneration } from './repository';
import { framePathOf, previewPathOf, signCreativeUrls } from './storage';
import type { Creative, CreativeView } from './types';

export type ContentCreatives = {
  /** The format has a creative preset (carousel does not). */
  supported: boolean;
  /** Oldest first. */
  versions: CreativeView[];
  readiness: PublishingReadiness;
};

type ViewContent = PlannableContent & { id: string; status: ContentStatus };

export async function buildCreativeViews(
  client: SupabaseClient<Database>,
  items: ViewContent[],
  creatives: Map<string, Creative[]>,
  /** The Brand Brain logo URL now (a version composed with another one can be recomposed). */
  logoUrl: string | null,
  now = Date.now(),
): Promise<Map<string, ContentCreatives>> {
  const paths: string[] = [];
  for (const item of items) {
    for (const creative of creatives.get(item.id) ?? []) {
      if (!creative.storagePath) continue;
      const frameCount = creative.brief?.frames?.length ?? 1;
      for (let index = 0; index < frameCount; index++) {
        const frame = framePathOf(creative.storagePath, index);
        paths.push(frame, previewPathOf(frame));
      }
    }
  }
  const urls = await signCreativeUrls(client, paths);

  const result = new Map<string, ContentCreatives>();
  for (const item of items) {
    const fingerprint = creativeFingerprint(item);
    const versions: CreativeView[] = (creatives.get(item.id) ?? []).map((creative) => {
      // A generation stopped without a word: shown as failed (the next generation clears it).
      const dead = isStaleGeneration(creative, now);
      return {
        id: creative.id,
        version: creative.version,
        status: dead ? 'failed' : creative.status,
        isCurrent: creative.isCurrent,
        preset: creative.preset,
        width: creative.width,
        height: creative.height,
        model: creative.model,
        quality: creative.quality,
        costUsd: creative.costUsd,
        durationMs: creative.durationMs,
        errorCode: dead ? 'timeout' : creative.errorCode,
        fallbacks: creative.fallbacks,
        stale: Boolean(creative.sourceFingerprint && creative.sourceFingerprint !== fingerprint),
        logoOutdated: creative.brief?.logoSource !== undefined && creative.brief.logoSource !== logoUrl,
        recomposedFrom: creative.brief?.recomposedFrom?.version ?? null,
        approvedAt: creative.approvedAt,
        createdAt: creative.createdAt,
        imageUrl: creative.storagePath ? (urls.get(creative.storagePath) ?? null) : null,
        previewUrl: creative.storagePath ? (urls.get(previewPathOf(creative.storagePath)) ?? null) : null,
        frames: Array.from({ length: creative.brief?.frames?.length ?? 1 }, (_, index) => {
          const frame = creative.storagePath ? framePathOf(creative.storagePath, index) : null;
          return {
            imageUrl: frame ? (urls.get(frame) ?? null) : null,
            previewUrl: frame ? (urls.get(previewPathOf(frame)) ?? null) : null,
          };
        }),
      };
    });
    const current = (creatives.get(item.id) ?? []).find((creative) => creative.isCurrent) ?? null;
    result.set(item.id, {
      supported: presetForFormat(item.format) !== null,
      versions,
      readiness: publishingReadiness({
        contentStatus: item.status,
        contentFingerprint: fingerprint,
        creative: current ? { status: current.status, sourceFingerprint: current.sourceFingerprint } : null,
      }),
    });
  }
  return result;
}
