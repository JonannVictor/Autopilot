// Frame files of a creative version: frame 0 is the final path itself
// (content_creatives.storage_path); the other screens of a story sequence
// derive from it ("…-f2.jpg", "…-f3.jpg"), so no extra column is needed —
// the frame count lives in the brief. Pure: UI, creative and publishing
// code share it.

/** Path of frame `index` of a version, derived from its final path. */
export function framePathOf(finalPath: string, index: number): string {
  return index === 0 ? finalPath : finalPath.replace(/\.jpg$/, `-f${index + 1}.jpg`);
}

/**
 * Path of the base image of frame `index`, derived from the version's base
 * path ("…-base.jpg", "…-base-f2.jpg", "…-base-f3.jpg"): a story sequence
 * stores one base per screen, like the finals.
 */
export function baseFramePathOf(basePath: string, index: number): string {
  return index === 0 ? basePath : basePath.replace(/-base\.jpg$/, `-base-f${index + 1}.jpg`);
}

/** Frame count of a creative brief (absent frames: the single legacy frame). */
export function briefFrameCount(brief: { frames?: unknown[] } | null | undefined): number {
  const count = brief?.frames?.length ?? 1;
  return Math.min(3, Math.max(1, count));
}
