// Secrets of the Publishing Engine, server only:
//  - access tokens are encrypted with AES-256-GCM before they reach the
//    database (social_account_tokens). The additional authenticated data binds
//    a ciphertext to its account and organization: copied to another row, it
//    does not decrypt;
//  - the OAuth "state" travels in a signed (HMAC-SHA256), short-lived,
//    httpOnly cookie, bound to the user and the organization that started the
//    connection.
// Both keys are derived (HKDF) from SOCIAL_TOKEN_ENCRYPTION_KEY: 32 random
// bytes in base64. The key never leaves this module's callers and is never
// logged; neither is a token.

import 'server-only';
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { SecretToken } from './types';

export const KEY_VERSION = 1;
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const SALT = 'autopilot/publishing/v1';

export type PublishingKeys = { encryption: Buffer; state: Buffer; version: number };

/** The keys from a base64 master key, or null when it is missing or not 32 bytes. */
export function deriveKeys(masterKey: string | undefined | null): PublishingKeys | null {
  if (!masterKey) return null;
  const master = Buffer.from(masterKey.trim(), 'base64');
  if (master.length !== 32) return null;
  const derive = (info: string) => Buffer.from(hkdfSync('sha256', master, SALT, info, 32));
  return { encryption: derive('token-encryption'), state: derive('oauth-state'), version: KEY_VERSION };
}

export type EncryptedToken = { ciphertext: string; iv: string; authTag: string; keyVersion: number };

/** What a token is bound to. */
export type TokenOwner = { socialAccountId: string; organizationId: string };

function additionalData(owner: TokenOwner): Buffer {
  return Buffer.from(`social_account:${owner.socialAccountId}|organization:${owner.organizationId}`, 'utf8');
}

export function encryptToken(token: SecretToken, owner: TokenOwner, keys: PublishingKeys): EncryptedToken {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keys.encryption, iv);
  cipher.setAAD(additionalData(owner));
  const ciphertext = Buffer.concat([cipher.update(token.reveal(), 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyVersion: keys.version,
  };
}

/** Throws when the ciphertext was tampered with, belongs to another account or another key. */
export function decryptToken(encrypted: EncryptedToken, owner: TokenOwner, keys: PublishingKeys): SecretToken {
  if (encrypted.keyVersion !== keys.version) throw new Error('Unknown token key version');
  const decipher = createDecipheriv(ALGORITHM, keys.encryption, Buffer.from(encrypted.iv, 'base64'));
  decipher.setAAD(additionalData(owner));
  decipher.setAuthTag(Buffer.from(encrypted.authTag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext, 'base64')), decipher.final()]);
  return new SecretToken(plain.toString('utf8'));
}

// -----------------------------------------------------------------------------
// OAuth state
// -----------------------------------------------------------------------------

/** How long a connection may take between "Conectar" and the callback. */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;

export type OAuthState = {
  /** Random value sent to the platform as `state` (and compared on the way back). */
  nonce: string;
  organizationId: string;
  userId: string;
  /** Expiry, epoch milliseconds. */
  expiresAt: number;
};

function sign(payload: string, keys: PublishingKeys): string {
  return createHmac('sha256', keys.state).update(payload).digest('base64url');
}

/** A new state and the cookie value that carries it. */
export function createOAuthState(input: { organizationId: string; userId: string }, keys: PublishingKeys, now = Date.now()): { state: OAuthState; cookie: string } {
  const state: OAuthState = {
    nonce: randomBytes(32).toString('base64url'),
    organizationId: input.organizationId,
    userId: input.userId,
    expiresAt: now + OAUTH_STATE_TTL_SECONDS * 1000,
  };
  const payload = Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  return { state, cookie: `${payload}.${sign(payload, keys)}` };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * The state of a cookie when its signature is valid, it has not expired and
 * `returnedState` (the `state` the platform sent back) is its nonce.
 * Otherwise null.
 */
export function verifyOAuthState(cookie: string | null | undefined, returnedState: string | null | undefined, keys: PublishingKeys, now = Date.now()): OAuthState | null {
  if (!cookie || !returnedState) return null;
  const dot = cookie.indexOf('.');
  if (dot <= 0) return null;
  const payload = cookie.slice(0, dot);
  if (!safeEqual(cookie.slice(dot + 1), sign(payload, keys))) return null;

  let state: OAuthState;
  try {
    state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as OAuthState;
  } catch {
    return null;
  }
  if (
    typeof state?.nonce !== 'string' ||
    typeof state.organizationId !== 'string' ||
    typeof state.userId !== 'string' ||
    typeof state.expiresAt !== 'number'
  ) {
    return null;
  }
  if (state.expiresAt <= now) return null;
  if (!safeEqual(state.nonce, returnedState)) return null;
  return state;
}
