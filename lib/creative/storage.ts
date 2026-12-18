// Creative files in Supabase Storage (private bucket "creatives", migration
// 0018). Paths are tenant-scoped:
//   {organization_id}/{content_id}/v{version}-{creative_id}.jpg          final
//   {organization_id}/{content_id}/v{version}-{creative_id}-base.jpg     without text/logo
//   {organization_id}/{content_id}/v{version}-{creative_id}-preview.jpg  list preview
// A story sequence derives the other screens from these paths ("-f2"/"-f3"
// finals and previews, "-base-f2"/"-base-f3" bases; see frames.ts).
// The database checks the final and base paths against the row
// (content_creatives_storage_path). Only the backend writes files (no user
// policy for writes); users read them through signed URLs created with their
// own client, so Storage RLS (members of the organization in the path) applies.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

type Client = SupabaseClient<Database>;

export const CREATIVES_BUCKET = 'creatives';
/** Signed URLs of the /content page: long enough for a review session, short enough to not travel far. */
export const SIGNED_URL_TTL_SECONDS = 60 * 60;

export type CreativePaths = { final: string; base: string; preview: string };

export { baseFramePathOf, framePathOf } from './frames';
import { baseFramePathOf, framePathOf } from './frames';

/** Every file path of a version with `frameCount` frames (bases + finals + previews). */
export function creativeFilePaths(paths: CreativePaths, frameCount: number): string[] {
  const indexes = Array.from({ length: Math.max(1, frameCount) }, (_, index) => index);
  const finals = indexes.map((index) => framePathOf(paths.final, index));
  return [...indexes.map((index) => baseFramePathOf(paths.base, index)), ...finals, ...finals.map(previewPathOf)];
}

export function creativePaths({ organizationId, contentId, version, id }: { organizationId: string; contentId: string; version: number; id: string }): CreativePaths {
  const stem = `${organizationId}/${contentId}/v${version}-${id}`;
  return { final: `${stem}.jpg`, base: `${stem}-base.jpg`, preview: `${stem}-preview.jpg` };
}

/** Preview path of a final path (derived: the preview has no column of its own). */
export function previewPathOf(finalPath: string): string {
  return finalPath.replace(/\.jpg$/, '-preview.jpg');
}

export type CreativeFiles = { bases: Buffer[]; finals: Buffer[]; previews: Buffer[] };

/** Uploads every file of a version; on any failure removes what was uploaded and rethrows. */
export async function uploadCreativeFiles(admin: Client, paths: CreativePaths, files: CreativeFiles): Promise<void> {
  const bucket = admin.storage.from(CREATIVES_BUCKET);
  const entries: [string, Buffer][] = [
    ...files.bases.map((file, index): [string, Buffer] => [baseFramePathOf(paths.base, index), file]),
    ...files.finals.map((file, index): [string, Buffer] => [framePathOf(paths.final, index), file]),
    ...files.previews.map((file, index): [string, Buffer] => [previewPathOf(framePathOf(paths.final, index)), file]),
  ];
  const uploaded: string[] = [];
  try {
    for (const [path, file] of entries) {
      const { error } = await bucket.upload(path, file, { contentType: 'image/jpeg', upsert: false, cacheControl: '31536000' });
      if (error) throw error;
      uploaded.push(path);
    }
  } catch (error) {
    if (uploaded.length > 0) await bucket.remove(uploaded).catch(() => undefined);
    throw error;
  }
}

/** Reads a stored file (backend), e.g. a base image to recompose. */
export async function downloadCreativeFile(admin: Client, path: string): Promise<Buffer> {
  const { data, error } = await admin.storage.from(CREATIVES_BUCKET).download(path);
  if (error) throw error;
  return Buffer.from(await data.arrayBuffer());
}

/**
 * Removes every file of a content (after the content was deleted: its rows go
 * by cascade, its files are removed here). Best effort: a failure is logged.
 */
export async function removeContentCreativeFiles(admin: Client, organizationId: string, contentId: string): Promise<void> {
  const bucket = admin.storage.from(CREATIVES_BUCKET);
  const folder = `${organizationId}/${contentId}`;
  try {
    const { data, error } = await bucket.list(folder, { limit: 1000 });
    if (error) throw error;
    const paths = (data ?? []).map((file) => `${folder}/${file.name}`);
    if (paths.length > 0) {
      const { error: removeError } = await bucket.remove(paths);
      if (removeError) throw removeError;
    }
  } catch (error) {
    console.error('[creative] could not remove the files of a deleted content', error);
  }
}

/** Page size of Storage listings. */
const LIST_PAGE = 1000;

async function listAll(bucket: ReturnType<Client['storage']['from']>, folder: string): Promise<string[]> {
  const names: string[] = [];
  for (let offset = 0; ; offset += LIST_PAGE) {
    const { data, error } = await bucket.list(folder, { limit: LIST_PAGE, offset });
    if (error) throw error;
    names.push(...(data ?? []).map((entry) => entry.name));
    if ((data ?? []).length < LIST_PAGE) return names;
  }
}

/**
 * Removes every creative file of an organization ("{organization_id}/…"),
 * after the organization was deleted: its rows go by cascade, its files do
 * not. Best effort like removeContentCreativeFiles(): a failure is logged.
 */
export async function removeOrganizationCreativeFiles(admin: Client, organizationId: string): Promise<void> {
  const bucket = admin.storage.from(CREATIVES_BUCKET);
  try {
    for (const contentFolder of await listAll(bucket, organizationId)) {
      const folder = `${organizationId}/${contentFolder}`;
      const paths = (await listAll(bucket, folder)).map((name) => `${folder}/${name}`);
      if (paths.length === 0) continue;
      const { error } = await bucket.remove(paths);
      if (error) throw error;
    }
  } catch (error) {
    console.error('[creative] could not remove the files of a deleted organization', error);
  }
}

/**
 * Signed URLs for paths the USER can read (Storage RLS: members of the
 * organization in the path). Paths the user cannot read get no URL.
 */
export async function signCreativeUrls(client: Client, paths: string[], expiresIn = SIGNED_URL_TTL_SECONDS): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  const unique = [...new Set(paths)];
  if (unique.length === 0) return urls;
  const { data, error } = await client.storage.from(CREATIVES_BUCKET).createSignedUrls(unique, expiresIn);
  if (error) throw error;
  for (const entry of data ?? []) {
    if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
  }
  return urls;
}
