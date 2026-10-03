// Scheduler (Etapa 3) against the real Supabase project (migration 0020) and
// the running app: scheduling, the worker's atomic claim, automatic retry,
// permanent failures, readiness checked again (and by the database), two
// workers at the same instant, the lock token, missed schedules, token
// renewal and expiry, the state machine the database enforces, the history
// (publication_attempts), the organization's time zone and the routes' guards.
//
// The platform is a FAKE adapter (no call to Meta, ever) over the real
// Publishing Engine store (createPublishingDeps) with a throwaway token key.
// Every worker run is restricted to the test organization, so these tests
// never touch real data. (The production cron may in theory pick a test
// publication during the milliseconds it is due; it would fail it with
// "token" because the key is not the app's — never publish.)
//
// Roles: A owns org A; B owns org B; A is a member of org B.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getContentItem, reopenContent } from '@/lib/content/repository';
import { chooseCreative } from '@/lib/creative/repository';
import { createOrganization, type Organization } from '@/lib/organization/repository';
import { encryptToken } from '@/lib/publishing/crypto';
import { PublishingError } from '@/lib/publishing/errors';
import { getPublication, getSocialAccount, listPublicationAttempts, reservePublication, saveToken } from '@/lib/publishing/repository';
import { createPublishingDeps } from '@/lib/publishing/server';
import { publicationFormatFor } from '@/lib/publishing/validation';
import { SecretToken, type PublishingAdapter, type SocialAccount } from '@/lib/publishing/types';
import { cancelPublication, getOrganizationTimeZone, schedulePublication } from '@/lib/scheduler/repository';
import { claimDuePublications } from '@/lib/scheduler/lock';
import { createSchedulerDeps } from '@/lib/scheduler/server';
import { runSchedulerTick } from '@/lib/scheduler/worker';
import { updateTimeZone } from '@/lib/settings/repository';
import { activateStrategy, createStrategyDraft } from '@/lib/strategy/repository';
import { activeStrategyInput } from './content-fixtures';
import { appConfigured, appFetch, CookieJar, deleteOwnedOrganizations, env, signIn, submitForm } from './helpers';
import { backend, configured, fixtures, PLAINTEXT_TOKEN, reserveError, secretKey, TEST_KEYS, type Client, type SignedIn } from './publishing-fixtures';

type Script = {
  publish?: PublishingAdapter['publish'];
  verify?: PublishingAdapter['verify'];
  refresh?: PublishingAdapter['refresh'];
};

let containerCounter = 0;

/** A fake platform that publishes (container saved first, like the real adapter). */
const publishOk: PublishingAdapter['publish'] = async (input, hooks) => {
  const containerId = input.existingContainerId ?? `179${Date.now() % 1_000_000}${++containerCounter}`;
  if (!input.existingContainerId) await hooks.onContainer(containerId);
  await hooks.beforePublish();
  return { containerId, mediaId: `178${Date.now() % 1_000_000}${containerCounter}`, permalink: 'https://www.instagram.com/p/SCHEDULED/', recovered: false };
};

describe.skipIf(!configured)('Supabase: scheduler', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  let account: SocialAccount;
  const strategies: Record<string, string> = {};
  const fx = fixtures(() => admin, strategies);

  /** The scheduler over the real store, the fake platform, only org A. */
  function scheduler(script: Script = {}) {
    const calls = { publish: 0, verify: 0, refresh: 0 };
    const adapter = {
      platform: 'instagram',
      supports: publicationFormatFor,
      authorizeUrl: () => 'https://invalid.example',
      exchangeCode: async () => Promise.reject(new Error('not used')),
      publish: async (input, hooks) => {
        calls.publish++;
        return (script.publish ?? publishOk)(input, hooks);
      },
      verify: async (token) => {
        calls.verify++;
        if (script.verify) return script.verify(token);
        return { externalAccountId: account.externalAccountId, accountName: account.accountName, accountType: 'BUSINESS' };
      },
      refresh: async (token) => {
        calls.refresh++;
        if (script.refresh) return script.refresh(token);
        return { token: new SecretToken('IGAA-renewed-integration-token'), issuedAt: new Date(), expiresAt: new Date(Date.now() + 60 * 86_400_000) };
      },
    } satisfies PublishingAdapter;
    // Creative files are not uploaded in these tests: the fake platform never downloads them.
    const publishing = { ...createPublishingDeps(admin, adapter, TEST_KEYS), signImageUrl: async () => 'https://invalid.example/creative.jpg' };
    return { deps: createSchedulerDeps(admin, publishing, { organizationId: orgA.id }), calls };
  }

  /** Approved content with its approved creative, scheduled for `at` (default: in 10 min). */
  async function scheduled(at = new Date(Date.now() + 10 * 60_000), overrides: Parameters<typeof fx.ready>[3] = {}) {
    const { item, creative } = await fx.ready(a.client, orgA, a.user.id, overrides);
    const publication = await schedulePublication(admin, { ...fx.reserveInput(orgA, item, creative, account, a.user.id), scheduledFor: at });
    expect(publication).toMatchObject({ status: 'scheduled', attempts: 0 });
    expect(Date.parse(publication!.scheduledFor!)).toBe(at.getTime());
    return { item, creative, publication: publication! };
  }

  /** Moves a scheduled time (or a retry) into the past: due now. */
  async function makeDue(publicationId: string, column: 'scheduled_for' | 'next_retry_at' = 'scheduled_for', agoMs = 1000) {
    const at = new Date(Date.now() - agoMs).toISOString();
    const { error } = await admin.from('publications').update(column === 'scheduled_for' ? { scheduled_for: at } : { next_retry_at: at }).eq('id', publicationId);
    expect(error).toBeNull();
  }

  async function storeToken(target: SocialAccount, issuedAt: Date) {
    const owner = { socialAccountId: target.id, organizationId: target.organizationId };
    await saveToken(admin, owner, encryptToken(new SecretToken(PLAINTEXT_TOKEN), owner, TEST_KEYS), { issuedAt, expiresAt: target.expiresAt ? new Date(target.expiresAt) : null });
  }

  beforeAll(async () => {
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Scheduler', segment: 'Estética', city: 'Recife', description: 'Clínica.' });
    orgB = await createOrganization(b.client, { name: 'Org B Scheduler', segment: 'S', city: 'C', description: 'D' });
    const member = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (member.error) throw member.error;
    for (const [client, org] of [[a.client, orgA], [b.client, orgB]] as const) {
      strategies[org.id] = (await activateStrategy(client, org.id, (await createStrategyDraft(client, org.id, activeStrategyInput(`Estratégia ${org.name}`))).id)).id;
    }
    account = await fx.connect(orgA, a.user.id);
    // A fresh token (not renewable yet): renewal tests set their own.
    await storeToken(account, new Date());
  });

  afterAll(async () => {
    const ids = [orgA?.id, orgB?.id].filter(Boolean) as string[];
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
    if (admin && ids.length > 0) {
      for (const table of ['publications', 'publication_attempts', 'social_accounts'] as const) {
        const { count } = await admin.from(table).select('*', { count: 'exact', head: true }).in('organization_id', ids);
        expect(count).toBe(0);
      }
    }
  });

  describe('publishing on schedule', () => {
    it('publication scheduled → worker → published, with the attempt in the history', async () => {
      const { publication } = await scheduled();
      const { deps, calls } = scheduler();

      // Not due yet: nothing is claimed.
      expect((await runSchedulerTick(deps)).claimed).toBe(0);
      expect(calls.publish).toBe(0);

      await makeDue(publication.id);
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, published: 1 });
      expect(calls.publish).toBe(1);
      const done = await getPublication(admin, orgA.id, publication.id);
      expect(done).toMatchObject({ status: 'published', attempts: 1, permalink: 'https://www.instagram.com/p/SCHEDULED/', accountName: account.accountName, lockToken: null });
      expect(done!.mediaId).toMatch(/^178/);

      // History: members of the organization read it; another organization does not.
      const history = await listPublicationAttempts(a.client, orgA.id, publication.id);
      expect(history).toEqual([expect.objectContaining({ attempt: 1, trigger: 'scheduled', result: 'published', errorCode: null })]);
      expect(await listPublicationAttempts(b.client, orgA.id, publication.id)).toEqual([]);
      // Users never write the history.
      const forged = await a.client.from('publication_attempts').insert({
        organization_id: orgA.id,
        publication_id: publication.id,
        attempt: 9,
        trigger: 'manual',
        started_at: new Date().toISOString(),
        finished_at: new Date().toISOString(),
        result: 'published',
      });
      expect(forged.error).not.toBeNull();

      // Published once: the next run has nothing to do.
      expect((await runSchedulerTick(deps)).claimed).toBe(0);
    });

    it('scheduled → temporary failure → automatic retry → published', async () => {
      const { publication } = await scheduled();
      let failures = 1;
      const { deps, calls } = scheduler({
        publish: async (input, hooks) => {
          if (failures-- > 0) throw new PublishingError('meta_error', { retryable: true, detail: { status: 500, code: 2, traceId: 'Trace_1' } });
          return publishOk(input, hooks);
        },
      });
      await makeDue(publication.id);
      const before = Date.now();
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, retryScheduled: 1 });
      const waiting = (await getPublication(admin, orgA.id, publication.id))!;
      expect(waiting).toMatchObject({ status: 'pending', attempts: 1, lastErrorCode: 'meta_error', lockToken: null });
      // First retry after ~2 min (±20 %).
      const delay = Date.parse(waiting.nextRetryAt!) - before;
      expect(delay).toBeGreaterThan(0.75 * 120_000);
      expect(delay).toBeLessThan(1.25 * 120_000 + 5000);

      // Not before its time.
      expect((await runSchedulerTick(deps)).claimed).toBe(0);
      await makeDue(publication.id, 'next_retry_at');
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, published: 1 });
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'published', attempts: 2 });
      expect(calls.publish).toBe(2);

      const history = await listPublicationAttempts(a.client, orgA.id, publication.id);
      expect(history.map((attempt) => [attempt.attempt, attempt.trigger, attempt.result, attempt.errorCode])).toEqual([
        [2, 'retry', 'published', null],
        [1, 'scheduled', 'retry_scheduled', 'meta_error'],
      ]);
      const { data } = await admin.from('publication_attempts').select('platform_code, platform_status, platform_trace').eq('publication_id', publication.id).eq('attempt', 1).single();
      expect(data).toEqual({ platform_code: 2, platform_status: 500, platform_trace: 'Trace_1' });
    });

    it('scheduled → permanent failure → failed (no retry)', async () => {
      const { publication } = await scheduled();
      const { deps, calls } = scheduler({ publish: async () => Promise.reject(new PublishingError('invalid_creative', { detail: { code: 36003 } })) });
      await makeDue(publication.id);
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, failed: 1, retryScheduled: 0 });
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'failed', lastErrorCode: 'invalid_creative', nextRetryAt: null });
      expect((await runSchedulerTick(deps)).claimed).toBe(0);
      expect(calls.publish).toBe(1);
    });

    it('two workers at the same instant: one platform call, one publication', async () => {
      const { publication } = await scheduled();
      const { deps, calls } = scheduler({
        publish: async (input, hooks) => {
          // Slow platform: the second worker runs while the first one is publishing.
          await new Promise((resolve) => setTimeout(resolve, 300));
          return publishOk(input, hooks);
        },
      });
      await makeDue(publication.id);
      const runs = await Promise.all([runSchedulerTick(deps), runSchedulerTick(deps), runSchedulerTick(deps)]);
      expect(runs.reduce((sum, run) => sum + run.claimed, 0)).toBe(1);
      expect(runs.reduce((sum, run) => sum + run.published, 0)).toBe(1);
      expect(calls.publish).toBe(1);
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'published', attempts: 1 });
      expect(await listPublicationAttempts(a.client, orgA.id, publication.id)).toHaveLength(1);
    });

    it('a stale attempt is taken over with a new lock token; the old one can no longer write', async () => {
      const { publication } = await scheduled();
      await makeDue(publication.id);
      // Worker 1 claims it and "crashes" (never finishes).
      const [first] = await claimDuePublications(admin, { organizationId: orgA.id });
      expect(first).toMatchObject({ claimedFrom: 'scheduled', publication: { id: publication.id, status: 'publishing', attempts: 1 } });
      expect((await runSchedulerTick(scheduler().deps)).claimed).toBe(0);
      // Its lock goes stale: the next run takes it over (recovery) and publishes.
      await admin.from('publications').update({ locked_at: new Date(Date.now() - 11 * 60_000).toISOString() }).eq('id', publication.id);
      const { deps } = scheduler();
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 1, published: 1 });
      const done = (await getPublication(admin, orgA.id, publication.id))!;
      expect(done).toMatchObject({ status: 'published', attempts: 2 });
      expect((await listPublicationAttempts(a.client, orgA.id, publication.id))[0]).toMatchObject({ trigger: 'recovery', attempt: 2 });
    });

    it('content without readiness is blocked: failed without a platform call', async () => {
      const { item, publication } = await scheduled();
      // A new creative becomes current but is not approved.
      const v2 = await fx.creative(orgA, item, a.user.id);
      await chooseCreative(a.client, orgA.id, v2.id);
      const { deps, calls } = scheduler();
      await makeDue(publication.id);
      expect(await runSchedulerTick(deps)).toMatchObject({ claimed: 0 });
      expect(calls.publish).toBe(0);
      // The database refused it at the claim (trigger): failed with the reason.
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'failed', lastErrorCode: 'creative_not_approved' });
    });

    it('reopening the content cancels its schedule', async () => {
      const { item, publication } = await scheduled();
      expect(await reopenContent(a.client, orgA.id, item.id)).toMatchObject({ status: 'draft' });
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'cancelled', lastErrorCode: 'content_reopened' });
      expect((await getContentItem(a.client, orgA.id, item.id))?.status).toBe('draft');
    });

    it('a schedule more than 6 hours late is not published (schedule_missed)', async () => {
      const { publication } = await scheduled();
      await makeDue(publication.id, 'scheduled_for', 7 * 3_600_000);
      const { deps, calls } = scheduler();
      expect((await runSchedulerTick(deps)).claimed).toBe(0);
      expect(calls.publish).toBe(0);
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'failed', lastErrorCode: 'schedule_missed' });
    });
  });

  describe('states the database enforces', () => {
    it('allowed and refused transitions', async () => {
      const { item, creative, publication } = await scheduled();
      // A publication never starts "pending" or "published".
      for (const status of ['pending', 'published', 'failed']) {
        const insert = await admin.from('publications').insert({
          organization_id: orgA.id,
          content_id: item.id,
          creative_id: creative.id,
          social_account_id: account.id,
          platform: 'instagram',
          format: 'feed_image',
          status,
        });
        expect(insert.error?.code).toMatch(/23514|23505/);
      }
      // scheduled → published directly: refused.
      const skip = await admin.from('publications').update({ status: 'published', completed_at: new Date().toISOString(), container_id: '1' }).eq('id', publication.id);
      expect(skip.error).toMatchObject({ code: '23514', hint: 'publication_invalid_status_change' });
      // A scheduled publication needs its time; a waiting one needs its retry time.
      expect((await admin.from('publications').update({ scheduled_for: null }).eq('id', publication.id)).error?.code).toBe('23514');

      // Moving to another time keeps one row (the unique live index).
      const later = new Date(Date.now() + 60 * 60_000);
      const moved = await schedulePublication(admin, { ...fx.reserveInput(orgA, item, creative, account, a.user.id), scheduledFor: later });
      expect(moved).toMatchObject({ id: publication.id, status: 'scheduled' });
    expect(Date.parse(moved!.scheduledFor!)).toBe(later.getTime());

      // "Publicar agora" takes a scheduled one over (no automatic retry from then on).
      const now = (await reservePublication(admin, fx.reserveInput(orgA, item, creative, account, a.user.id)))!;
      expect(now).toMatchObject({ id: publication.id, status: 'publishing', scheduledFor: null, attempts: 1 });
      expect(now.lockToken).toMatch(/^[0-9a-f-]{36}$/);
      // While it runs: no rescheduling, no cancelling.
      expect(await schedulePublication(admin, { ...fx.reserveInput(orgA, item, creative, account, a.user.id), scheduledFor: later })).toBeNull();
      expect(await cancelPublication(admin, orgA.id, publication.id)).toBeNull();
    });

    it('cancelling: only before it starts; cancelled is final; scheduling again creates a new one', async () => {
      const { item, creative, publication } = await scheduled();
      expect(await cancelPublication(admin, orgB.id, publication.id)).toBeNull();
      expect(await cancelPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'cancelled' });
      const revive = await admin.from('publications').update({ status: 'scheduled' }).eq('id', publication.id);
      expect(revive.error).toMatchObject({ code: '23514', hint: 'publication_final' });
      const again = await schedulePublication(admin, { ...fx.reserveInput(orgA, item, creative, account, a.user.id), scheduledFor: new Date(Date.now() + 20 * 60_000) });
      expect(again!.id).not.toBe(publication.id);
      // Users never write publications.
      const direct = await a.client.from('publications').update({ status: 'cancelled' }).eq('id', again!.id).select('id');
      expect(direct.data ?? []).toHaveLength(0);
      expect(await getPublication(admin, orgA.id, again!.id)).toMatchObject({ status: 'scheduled' });
    });

    it('scheduling needs the same readiness as publishing (database check)', async () => {
      const item = await fx.draft(a.client, orgA);
      const made = await fx.creative(orgA, item, a.user.id);
      expect(await reserveError(schedulePublication(admin, { ...fx.reserveInput(orgA, item, made, account, a.user.id), scheduledFor: new Date(Date.now() + 3_600_000) }))).toBe(
        'content_not_approved',
      );
    });

    it('only service_role can call the scheduler functions', async () => {
      for (const client of [a.client, b.client]) {
        expect((await client.rpc('claim_due_publications', {})).error).not.toBeNull();
        expect((await client.rpc('claim_token_refresh', {})).error).not.toBeNull();
      }
    });
  });

  describe('token renewal', () => {
    it('token close to expiry → renewed (encrypted, new expiry)', async () => {
      await admin.from('social_accounts').update({ expires_at: new Date(Date.now() + 5 * 86_400_000).toISOString(), token_refresh_attempted_at: null }).eq('id', account.id);
      account = (await getSocialAccount(admin, orgA.id))!;
      await storeToken(account, new Date(Date.now() - 55 * 86_400_000));
      const { deps, calls } = scheduler();
      expect(await runSchedulerTick(deps)).toMatchObject({ renewed: 1, renewalFailed: 0 });
      expect(calls.refresh).toBe(1);
      const renewed = (await getSocialAccount(admin, orgA.id))!;
      expect(renewed.status).toBe('connected');
      expect(Date.parse(renewed.expiresAt!)).toBeGreaterThan(Date.now() + 59 * 86_400_000);
      expect(renewed.tokenRefreshedAt).not.toBeNull();
      expect(renewed.tokenRefreshFailures).toBe(0);
      const { data } = await admin.from('social_account_tokens').select('ciphertext').eq('social_account_id', account.id).single();
      expect(data!.ciphertext).not.toContain('IGAA-renewed');
      // Just renewed: the next run leaves it alone.
      expect(await runSchedulerTick(deps)).toMatchObject({ renewed: 0, renewalFailed: 0 });
      account = renewed;
    });

    it('refresh failure → needs_reauth, and scheduled publications do not go out', async () => {
      const { publication } = await scheduled();
      await admin.from('social_accounts').update({ expires_at: new Date(Date.now() + 5 * 86_400_000).toISOString(), token_refresh_attempted_at: null }).eq('id', account.id);
      account = (await getSocialAccount(admin, orgA.id))!;
      await storeToken(account, new Date(Date.now() - 55 * 86_400_000));
      const { deps, calls } = scheduler({ verify: async () => Promise.reject(new PublishingError('token_expired', { detail: { code: 190 } })) });
      expect(await runSchedulerTick(deps)).toMatchObject({ renewed: 0, renewalFailed: 1 });
      expect(await getSocialAccount(a.client, orgA.id)).toMatchObject({ status: 'needs_reauth', lastErrorCode: 'token_expired' });

      await makeDue(publication.id);
      await runSchedulerTick(deps);
      expect(calls.publish).toBe(0);
      expect(await getPublication(admin, orgA.id, publication.id)).toMatchObject({ status: 'failed', lastErrorCode: 'account_disconnected' });
    });

    it('a connected account past its expiry is marked for a new connection', async () => {
      account = await fx.connect(orgA, a.user.id, { expiresAt: new Date(Date.now() - 60_000) });
      expect((await runSchedulerTick(scheduler().deps)).expired).toBe(1);
      expect(await getSocialAccount(admin, orgA.id)).toMatchObject({ status: 'needs_reauth', lastErrorCode: 'token_expired' });
      // Reconnect for the next tests.
      account = await fx.connect(orgA, a.user.id);
      await storeToken(account, new Date());
    });
  });

  describe('time zone', () => {
    it('owners/admins save a known zone; unknown zones and members are refused', async () => {
      expect(await getOrganizationTimeZone(a.client, orgA.id)).toBe('America/Sao_Paulo');
      await updateTimeZone(a.client, orgA.id, 'Europe/Lisbon');
      expect(await getOrganizationTimeZone(a.client, orgA.id)).toBe('Europe/Lisbon');
      await expect(updateTimeZone(a.client, orgA.id, 'Mars/Olympus')).rejects.toMatchObject({ code: '23514' });
      // A is a member of org B.
      await expect(updateTimeZone(a.client, orgB.id, 'Europe/Lisbon')).rejects.toBeTruthy();
      expect(await getOrganizationTimeZone(b.client, orgB.id)).toBe('America/Sao_Paulo');
      await updateTimeZone(a.client, orgA.id, 'America/Sao_Paulo');
    });
  });
});

// =============================================================================
// App over HTTP
// =============================================================================

describe.skipIf(!(appConfigured && secretKey))('App: scheduling over HTTP', () => {
  let a: SignedIn;
  let b: SignedIn;
  let admin: Client;
  let orgA: Organization;
  let orgB: Organization;
  const jarA = new CookieJar();
  let jarAinB: CookieJar;
  const strategies: Record<string, string> = {};
  const fx = fixtures(() => admin, strategies);

  beforeAll(async () => {
    admin = backend();
    a = await signIn(env.a);
    b = await signIn(env.b);
    await deleteOwnedOrganizations(a.client, a.user.id);
    await deleteOwnedOrganizations(b.client, b.user.id);
    orgA = await createOrganization(a.client, { name: 'Org A Scheduler HTTP', segment: 'S', city: 'C', description: 'D' });
    orgB = await createOrganization(b.client, { name: 'Org B Scheduler HTTP', segment: 'S', city: 'C', description: 'D' });
    const member = await b.client.from('organization_members').insert({ organization_id: orgB.id, user_id: a.user.id, role: 'member' });
    if (member.error) throw member.error;
    for (const [client, org] of [[a.client, orgA], [b.client, orgB]] as const) {
      strategies[org.id] = (await activateStrategy(client, org.id, (await createStrategyDraft(client, org.id, activeStrategyInput(`Estratégia ${org.name}`))).id)).id;
    }
    await submitForm('/login', jarA, { email: env.a.email, password: env.a.password });
    jarA.set('autopilot_org', orgA.id);
    jarAinB = jarA.clone();
    jarAinB.set('autopilot_org', orgB.id);
  });

  afterAll(async () => {
    if (a) await deleteOwnedOrganizations(a.client, a.user.id);
    if (b) await deleteOwnedOrganizations(b.client, b.user.id);
  });

  const scheduleRequest = (jar: CookieJar | undefined, body: unknown, origin?: string) =>
    appFetch('/api/publishing/schedule', { jar, method: 'POST', body: JSON.stringify(body), origin });

  it('the internal endpoint has no session and refuses anyone without the secret', async () => {
    const attempts: Record<string, string>[] = [{}, { authorization: 'Bearer wrong-secret-wrong-secret-wrong-secret-0000' }, { authorization: 'Basic abc' }];
    for (const headers of attempts) {
      const response = await fetch(`${env.appUrl}/api/internal/scheduler`, { method: 'POST', headers, redirect: 'manual' });
      // 401 (secret configured) or 503 (not configured in this environment): never a redirect to /login, never 202.
      expect([401, 503]).toContain(response.status);
    }
    const get = await fetch(`${env.appUrl}/api/internal/scheduler`, { redirect: 'manual' });
    expect(get.status).toBe(405);
  });

  it('"Agendar": guards, time rules in the organization zone, then cancel', async () => {
    const { item } = await fx.ready(a.client, orgA, a.user.id);
    const local = (offsetMs: number) => {
      const date = new Date(Date.now() + offsetMs);
      return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .format(date)
        .replace(' ', 'T');
    };
    expect((await scheduleRequest(jarA, { contentId: item.id, scheduledFor: local(3_600_000) }, 'https://evil.example')).status).toBe(403);
    expect((await scheduleRequest(undefined, { contentId: item.id, scheduledFor: local(3_600_000) })).status).not.toBe(200);
    expect((await scheduleRequest(jarA, { contentId: item.id, scheduledFor: '2026-10-05T10:00:00Z' })).status).toBe(400);

    // Member of org B.
    const theirs = await fx.ready(b.client, orgB, b.user.id);
    const member = await scheduleRequest(jarAinB, { contentId: theirs.item.id, scheduledFor: local(3_600_000) });
    expect(member.status).toBe(403);

    // No account yet.
    expect(await (await scheduleRequest(jarA, { contentId: item.id, scheduledFor: local(3_600_000) })).json()).toMatchObject({ code: 'account_disconnected' });
    await fx.connect(orgA, a.user.id);

    const tooSoon = await scheduleRequest(jarA, { contentId: item.id, scheduledFor: local(60_000) });
    // 400 (too soon) when the app has the Meta app configured; 503 (not configured) otherwise.
    expect([400, 503]).toContain(tooSoon.status);
    if (tooSoon.status === 503) return;
    expect(await tooSoon.json()).toMatchObject({ code: 'invalid_time' });
    expect((await scheduleRequest(jarA, { contentId: item.id, scheduledFor: local(120 * 86_400_000) })).status).toBe(400);

    const ok = await scheduleRequest(jarA, { contentId: item.id, scheduledFor: local(3_600_000) });
    expect(ok.status).toBe(200);
    const view = ((await ok.json()) as { publication: { id: string; status: string; scheduledFor: string } }).publication;
    expect(view.status).toBe('scheduled');
    expect(Math.abs(Date.parse(view.scheduledFor) - (Date.now() + 3_600_000))).toBeLessThan(61_000);
    expect(JSON.stringify(view)).not.toMatch(/lock|token/i);

    // The card shows it.
    const html = await (await appFetch('/content', { jar: jarA })).text();
    expect(html).toContain('Agendado no Instagram');

    // Cancel: cross-site refused; then cancelled once.
    expect((await appFetch(`/api/publishing/${view.id}/cancel`, { jar: jarA, method: 'POST', origin: 'https://evil.example' })).status).toBe(403);
    expect((await appFetch(`/api/publishing/${view.id}/cancel`, { jar: jarA, method: 'POST' })).status).toBe(200);
    expect(await (await appFetch(`/api/publishing/${view.id}/cancel`, { jar: jarA, method: 'POST' })).json()).toMatchObject({ code: 'not_cancellable' });
    expect(await getPublication(admin, orgA.id, view.id)).toMatchObject({ status: 'cancelled' });
  });
});
