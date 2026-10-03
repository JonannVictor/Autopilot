// POST /api/internal/scheduler — one scheduler run, called every minute by the
// database (pg_cron → pg_net, migration 0020) when something is due. Not for
// people: no session, only the shared secret (SCHEDULER_SECRET, sent as
// "Authorization: Bearer …"); anything else is 401. It takes no input (no
// URL, no id, nothing to fetch): what to do comes from the database. Answers
// 202 at once and works in the background (after(), within maxDuration);
// overlapping runs are safe because every job is claimed atomically.

import { after } from 'next/server';
import { errorSummary } from '@/lib/publishing/errors';
import { getSchedulerDeps, isAuthorizedSchedulerRequest, schedulerSecret } from '@/lib/scheduler/server';
import { runSchedulerTick } from '@/lib/scheduler/worker';
import { createAdminClient } from '@/lib/supabase/admin';

export const maxDuration = 300;

const NO_STORE = { 'cache-control': 'no-store' };

export async function POST(request: Request) {
  const secret = schedulerSecret();
  if (!secret) return Response.json({ message: 'Scheduler not configured.' }, { status: 503, headers: NO_STORE });
  if (!isAuthorizedSchedulerRequest(request.headers.get('authorization'), secret)) {
    return Response.json({ message: 'Unauthorized.' }, { status: 401, headers: NO_STORE });
  }

  const admin = createAdminClient();
  const deps = admin ? getSchedulerDeps(admin) : null;
  if (!deps) return Response.json({ message: 'Publishing not configured.' }, { status: 503, headers: NO_STORE });

  after(() =>
    runSchedulerTick(deps).catch((error: unknown) => console.error('[scheduler] tick failed', errorSummary(error))),
  );
  return Response.json({ accepted: true }, { status: 202, headers: NO_STORE });
}
