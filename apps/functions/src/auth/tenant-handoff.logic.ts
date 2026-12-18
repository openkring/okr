// apps/functions/src/auth/tenant-handoff.logic.ts
//
// Switching apps without signing in again (2026-12-18). One person has one login per tenant (one uid
// each, users are single-tenant), and every tenant app keeps its own Firebase session, so the app
// switcher used to land on a login wall every time. Now the switcher asks for a one-time handoff code
// (createTenantHandoff, signed in, App Check) for the person's own login in the target tenant, opens
// the target app with it in the URL fragment, and the target app trades it for a custom token
// (redeemTenantHandoff, App Check, no auth). Decided with the owner: every login switches without a
// password, admin roles included. The pure parts live here — no Firebase.

import { createHash, randomBytes } from 'node:crypto';

import type { LoginAccount } from './login-tenants';

/** How long a code may be redeemed: long enough for an in-app browser to load the target app. */
export const HANDOFF_TTL_MILLIS = 2 * 60 * 1000;
/** Codes per uid per window: far above any real switching, low enough to stop a runaway client. */
export const HANDOFF_LIMIT = { bucket: 'tenantHandoffCreate', limit: 60, windowMs: 60 * 60 * 1000 } as const;
/** Server-only collection: no client rule, so the default deny applies. Doc id = sha256 of the code. */
export const HANDOFF_COLLECTION = 'tenant-handoffs';

export interface HandoffDoc {
  /** the login the code signs in to (the person's account in the target tenant) */
  uid: string;
  /** the tenant whose app may redeem it */
  tenantId: string;
  /** the login that asked for it */
  fromUid: string;
  createdAt: number;
  expiresAt: number;
}

/** 32 random bytes as base64url (43 characters, 256 bits): never typed, only carried in a URL fragment. */
export function generateHandoffCode(bytes: (n: number) => Buffer = randomBytes): string {
  return bytes(32).toString('base64url');
}

export function isHandoffCode(input: unknown): input is string {
  return typeof input === 'string' && /^[A-Za-z0-9_-]{43}$/.test(input);
}

/** The doc id of a code: only its hash is stored, so a read of the collection signs nobody in. */
export function handoffId(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

export type HandoffRefusal = 'invalid-argument' | 'not-found' | 'failed-precondition' | 'deadline-exceeded';
export type Decision<T> = ({ ok: true } & T) | { ok: false; code: HandoffRefusal };

/**
 * The login a handoff to `targetTenantId` signs in to: the person's one account there (from
 * `loginTenantsOf`, which already dropped archived, disabled and missing logins). Two accounts in the
 * same tenant are refused rather than guessed — the target app then shows its normal login.
 */
export function pickTargetAccount(accounts: LoginAccount[], targetTenantId: unknown): Decision<{ uid: string; tenantId: string }> {
  if (typeof targetTenantId !== 'string' || !/^[a-z][a-z0-9]{1,30}$/.test(targetTenantId)) return { ok: false, code: 'invalid-argument' };
  const uids = [...new Set(accounts.filter((a) => a.tenants.includes(targetTenantId)).map((a) => a.uid))];
  if (uids.length === 0) return { ok: false, code: 'not-found' };
  if (uids.length > 1) return { ok: false, code: 'failed-precondition' };
  return { ok: true, uid: uids[0], tenantId: targetTenantId };
}

/** The fields of `users/{uid}` the redeem re-checks; the account may have changed since the code was made. */
export type HandoffUserDoc = { tenants?: string[]; isArchived?: boolean };

/** Whether a stored code may sign in to the app of `tenantId` now. */
export function decideRedeem(input: {
  stored: HandoffDoc | undefined;
  tenantId: unknown;
  userDoc: HandoffUserDoc | undefined;
  authDisabled: boolean | undefined;
  now: number;
}): Decision<{ uid: string }> {
  const { stored, tenantId, userDoc, authDisabled, now } = input;
  if (!stored) return { ok: false, code: 'not-found' };
  if (stored.expiresAt <= now) return { ok: false, code: 'deadline-exceeded' };
  if (stored.tenantId !== tenantId) return { ok: false, code: 'failed-precondition' };
  if (!userDoc || userDoc.isArchived === true || !(userDoc.tenants ?? []).includes(stored.tenantId)) return { ok: false, code: 'failed-precondition' };
  if (authDisabled !== false) return { ok: false, code: 'failed-precondition' };
  return { ok: true, uid: stored.uid };
}
