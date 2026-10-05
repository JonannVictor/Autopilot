// Shared fixtures of the Publishing Engine and Scheduler integration tests:
// the backend client, a throwaway token key, approved content with its approved
// creative, a connected account — written like the app does. No call to Meta.

import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { approveContent, insertContentDrafts } from '@/lib/content/repository';
import { creativeFingerprint } from '@/lib/creative/planner';
import { approveCreative, completeCreative, insertGeneratingCreative } from '@/lib/creative/repository';
import { creativePaths } from '@/lib/creative/storage';
import type { Creative, CreativeBrief } from '@/lib/creative/types';
import type { ContentItem } from '@/lib/content/types';
import type { Organization } from '@/lib/organization/repository';
import { deriveKeys } from '@/lib/publishing/crypto';
import { PublishingError } from '@/lib/publishing/errors';
import { saveConnectedAccount, type ReserveInput } from '@/lib/publishing/repository';
import type { SocialAccount } from '@/lib/publishing/types';
import type { Database } from '@/types/database';
import { batch, TODAY, writtenDraft } from './content-fixtures';
import { env, signIn, supabaseConfigured } from './helpers';

export type SignedIn = Awaited<ReturnType<typeof signIn>>;
export type Client = SupabaseClient<Database>;

export const secretKey = process.env.SUPABASE_SECRET_KEY ?? '';
export const configured = supabaseConfigured && Boolean(secretKey);

/** The backend's client (service role), like lib/supabase/admin.ts. Test-only. */
export function backend(): Client {
  return createSupabaseClient<Database>(env.supabaseUrl, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** A throwaway key for the token tests (the app's key is never needed here). */
export const TEST_KEYS = deriveKeys(Buffer.alloc(32, 3).toString('base64'))!;
export const PLAINTEXT_TOKEN = 'IGAA-integration-test-token-never-shown';

export const BRIEF = {
  version: 1,
  format: 'post',
  preset: 'feed_portrait',
  aspectRatio: '4:5',
  width: 1024,
  height: 1280,
  visualConcept: 'Test.',
  subject: 'Test.',
  environment: 'Test.',
  composition: 'Test.',
  mood: 'Test',
  lighting: 'Test',
  style: 'photographic',
  colorPalette: [],
  textOverlay: { mode: 'none', position: 'bottom', headline: null, cta: null },
  typographyGuidance: '',
  logoUsage: 'none',
  negativeConstraints: [],
  warnings: [],
  writtenBy: null,
  recomposedFrom: null,
} satisfies CreativeBrief;

/** Shared fixtures: content, creatives and accounts written like the app does. */
export function fixtures(getAdmin: () => Client, strategies: Record<string, string>) {
  let externalCounter = 0;

  async function draft(client: Client, org: Organization, overrides: Parameters<typeof writtenDraft>[0] = {}): Promise<ContentItem> {
    const [item] = await insertContentDrafts(client, org.id, strategies[org.id], batch([writtenDraft({ plannedDate: TODAY, ...overrides })]));
    return item;
  }

  /** A finished, current creative (file paths only: nothing is downloaded in these tests). */
  async function creative(org: Organization, item: ContentItem, createdBy: string): Promise<Creative> {
    const admin = getAdmin();
    const story = item.format === 'story';
    const generating = await insertGeneratingCreative(admin, { organizationId: org.id, contentId: item.id, preset: story ? 'story' : 'feed_portrait', createdBy });
    const paths = creativePaths({ organizationId: org.id, contentId: item.id, version: generating.version, id: generating.id });
    return completeCreative(admin, generating, {
      storagePath: paths.final,
      baseStoragePath: paths.base,
      width: story ? 1008 : 1024,
      height: story ? 1792 : 1280,
      byteSize: 300_000,
      provider: 'openai',
      model: 'gpt-image-2.5-flare',
      quality: 'medium',
      prompt: 'Test prompt.',
      brief: BRIEF,
      briefVersion: 1,
      costUsd: 0.01,
      durationMs: 1000,
      fallbacks: [],
      sourceFingerprint: creativeFingerprint(item),
    });
  }

  /** Approved content with its approved current creative (owner/admin client). */
  async function ready(owner: Client, org: Organization, ownerId: string, overrides: Parameters<typeof writtenDraft>[0] = {}) {
    const item = await draft(owner, org, overrides);
    const made = await creative(org, item, ownerId);
    const approvedCreative = await approveCreative(owner, org.id, made.id);
    const approved = await approveContent(owner, org.id, item.id, item.updatedAt);
    return { item: approved, creative: approvedCreative };
  }

  /** Instagram account of each organization: reconnecting reuses it (another account is refused, 0023). */
  const externalIds = new Map<string, string>();

  async function connect(org: Organization, connectedBy: string, overrides: { expiresAt?: Date | null } = {}): Promise<SocialAccount> {
    if (!externalIds.has(org.id)) externalIds.set(org.id, `1784140000${Date.now() % 100000}${++externalCounter}`);
    return saveConnectedAccount(getAdmin(), {
      organizationId: org.id,
      platform: 'instagram',
      profile: { externalAccountId: externalIds.get(org.id)!, accountName: `teste.${org.name.split(' ')[1].toLowerCase()}`, accountType: 'BUSINESS' },
      permissions: ['instagram_business_basic', 'instagram_business_content_publish'],
      expiresAt: overrides.expiresAt === undefined ? new Date(Date.now() + 50 * 86_400_000) : overrides.expiresAt,
      connectedBy,
    });
  }

  function reserveInput(org: Organization, item: ContentItem, made: Pick<Creative, 'id'>, account: Pick<SocialAccount, 'id'>, requestedBy: string): ReserveInput {
    return {
      organizationId: org.id,
      contentId: item.id,
      creativeId: made.id,
      socialAccountId: account.id,
      platform: 'instagram',
      format: item.format === 'story' ? 'story_image' : 'feed_image',
      requestedBy,
    };
  }

  return { draft, creative, ready, connect, reserveInput };
}

export async function reserveError(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof PublishingError) return error.code;
    return (error as { code?: string }).code ?? 'unknown';
  }
}
