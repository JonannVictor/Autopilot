// The app's Creative Engine wiring: the real AI services, the service-role
// client for the backend writes (rows and files) and the real composition.
// Server only: the service-role key never leaves the server.

import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getImageService } from '@/lib/ai/image/server';
import { getAIService } from '@/lib/ai/server';
import type { Database } from '@/types/database';
import { composeCreative } from './compose';
import { loadLogo } from './logo';
import { completeCreative, failCreative } from './repository';
import type { CreativeDeps } from './service';
import { CREATIVES_BUCKET, downloadCreativeFile, uploadCreativeFiles } from './storage';

export function getCreativeDeps(admin: SupabaseClient<Database>): CreativeDeps {
  return {
    ai: getAIService(),
    images: getImageService(),
    store: {
      complete: (creative, done) => completeCreative(admin, creative, done),
      fail: (creativeId, failure) => failCreative(admin, creativeId, failure),
    },
    files: {
      upload: (paths, files) => uploadCreativeFiles(admin, paths, files),
      download: (path) => downloadCreativeFile(admin, path),
      remove: async (paths) => {
        const { error } = await admin.storage.from(CREATIVES_BUCKET).remove(paths);
        if (error) throw error;
      },
    },
    loadLogo: (url, signal) => loadLogo(url, { signal }),
    compose: composeCreative,
  };
}
