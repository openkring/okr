// apps/functions/src/auth/tenant-handoff.logic.ts
//
// Switching apps without signing in again (2026-12-18). One person has one login per tenant (one uid
// each, users are single-tenant), and every tenant app keeps its own Firebase session, so the app
// switcher used to land on a login wall every time. Now the switcher asks for a one-time handoff code
// (createTenantHandoff, signed in, App Check) for the person's own login in the target tenant, opens
// the target app with it in the URL fragment, and the target app trades it for a custom token
// (redeemTenantHandoff, App Check, no auth). Admin roles included (owner's decision).
//
// A shared personKey is NOT proof that two logins belong to one human: a tenant admin can create a
// users doc with any personKey. So two logins switch freely only once they are LINKED, and a link is
// made by the person: on the first switch they type the target login's password inside their own
// session of the source app (password checked server-side). Links are transitive (A–B and B–C let A
// switch to C), and a link dies when either login's email changes (the link keeps a hash of each) or
// an admin sets its password (setPassword drops it). Sessions an admin opened by impersonation
// (`impersonatedBy` claim) never hand over. The pure parts live here — no Firebase.

import { createHash, randomBytes } from 'node:crypto';

import type { LoginAccount } from './login-tenants';

/** How long a code may be redeemed: long enough for an in-app browser to load the target app. */
export const HANDOFF_TTL_MILLIS = 2 * 60 * 1000;
/** Codes per uid per window: far above any real switching, low enough to stop a runaway client. */
export const HANDOFF_LIMIT = { bucket: 'tenantHandoffCreate', limit: 60, windowMs: 60 * 60 * 1000 } as const;
/** Server-only collection: no client rule, so the default deny applies. Doc id = sha256 of the code. */
export const HANDOFF_COLLECTION = 'tenant-handoffs';

/** Server-only, like HANDOFF_COLLECTION. Doc id = linkId(a, b). */
export const LINK_COLLECTION = 'tenant-login-links';
/** Password attempts per target login per window when making a link (fail closed). */
export const LINK_PASSWORD_LIMIT = { bucket: 'tenantLinkPassword', limit: 5, windowMs: 15 * 60 * 1000, failClosed: true } as const;

export interface LoginLinkDoc {
  /** the two linked logins, sorted */
  uids: [string, string];
  personKey: string;
  /** sha256 of each login's Auth email when linked: an email change on either side ends the link */
  emailHashes: Record<string, string>;
  createdAt: number;
}

/** The doc id of the link between two logins, the same in both directions. */
export function linkId(a: string, b: string): string {
  return [a, b].sort().join('_');
}

export function emailHash(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

/** A new link doc between two logins of one person, with their current emails. */
export function newLink(a: string, b: string, personKey: string, emails: ReadonlyMap<string, string>, now: number): LoginLinkDoc {
  const [x, y] = [a, b].sort() as [string, string];
  return { uids: [x, y], personKey, emailHashes: { [x]: emailHash(emails.get(x) ?? ''), [y]: emailHash(emails.get(y) ?? '') }, createdAt: now };
}

/**
 * The logins `from` may switch to without a password: every login reachable through links that are
 * still valid — both ends among the person's live logins (`emails`: uid → current Auth email) and
 * neither email changed since the link was made. `from` itself is included.
 */
export function linkedLogins(from: string, links: readonly LoginLinkDoc[], emails: ReadonlyMap<string, string>): Set<string> {
  const valid = links.filter((l) => l.uids.every((u) => {
    const email = emails.get(u);
    return !!email && l.emailHashes?.[u] === emailHash(email);
  }));
  const reached = new Set([from]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const { uids: [a, b] } of valid) {
      if (reached.has(a) !== reached.has(b)) {
        reached.add(a);
        reached.add(b);
        grew = true;
      }
    }
  }
  return reached;
}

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
