// apps/functions/src/file-sync/login-code.logic.ts
//
// Connecting a Mac to the file sync (spec 1.190 §5.3): Firebase Auth enforces App Check on every
// sign-in, so the Mac program cannot sign in on its own. The person fetches a one-time code in the
// app (createFileSyncLoginCode, App Check enforced) and the program trades it for a custom token
// plus an App Check token (redeemFileSyncLoginCode). The pure parts live here — no Firebase.

import { createHash, randomInt } from 'node:crypto';

/** 31 characters, without 0/O and 1/I/L: a code read off a screen is typed without guessing. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/**
 * 12 of 31 characters ≈ 59.4 bits. The redeem is unauthenticated, so the code alone is the proof:
 * together with the global failure throttle below, guessing a live code is out of reach.
 */
export const CODE_LENGTH = 12;
/** Characters per group as shown and typed: `XXXX-XXXX-XXXX`. */
export const CODE_GROUP = 4;
/** How long a code may be redeemed. */
export const CODE_TTL_MILLIS = 10 * 60 * 1000;
/** Codes per uid per hour. */
export const CODE_LIMIT_PER_HOUR = 5;
/** Length of the create rate-limit window. */
export const CODE_WINDOW_MILLIS = 60 * 60 * 1000;
/** Lifetime of the App Check token handed out with the custom token (only the first sign-in uses it). */
export const LOGIN_APP_CHECK_TTL_MILLIS = 30 * 60 * 1000;

/** Server-only collection: no client rule, so the default deny applies. Doc id = sha256 of the code. */
export const LOGIN_CODE_COLLECTION = 'file-sync-login-codes';

export interface LoginCodeDoc {
  uid: string;
  tenantId: string;
  createdAt: number;
  expiresAt: number;
}

export type UserDoc = { tenants?: string[]; disabled?: boolean };

/** A new code, e.g. `K7QM-3XRT-P9WA` (shown and typed with dashes; any dash/space is ignored when redeemed). */
export function generateCode(rand: (max: number) => number = randomInt): string {
  let raw = '';
  for (let i = 0; i < CODE_LENGTH; i++) raw += CODE_ALPHABET[rand(CODE_ALPHABET.length)];
  return formatCode(raw);
}

/** A normalized code in groups of four, joined by dashes. */
export function formatCode(normalized: string): string {
  const groups: string[] = [];
  for (let i = 0; i < normalized.length; i += CODE_GROUP) groups.push(normalized.slice(i, i + CODE_GROUP));
  return groups.join('-');
}

/** Upper case, without dashes and blanks; undefined when it cannot be a code (wrong length or characters). */
export function normalizeCode(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const raw = input.toUpperCase().replace(/[\s-]/g, '');
  if (raw.length !== CODE_LENGTH) return undefined;
  for (const c of raw) if (!CODE_ALPHABET.includes(c)) return undefined;
  return raw;
}

/** The doc id of a normalized code: the code itself is never stored. */
export function codeId(normalized: string): string {
  return createHash('sha256').update(normalized).digest('hex');
}

export type CreateRefusal = 'unauthenticated' | 'invalid-argument' | 'permission-denied' | 'resource-exhausted';

/**
 * May the caller get a code for `tenantId`? The user doc must exist, not be disabled (a missing field
 * means enabled) and list the tenant.
 */
export function decideCreate(input: { uid?: string; tenantId: unknown; userDoc?: UserDoc; codesLastHour: number }): { ok: true; tenantId: string } | { ok: false; code: CreateRefusal } {
  if (!input.uid) return { ok: false, code: 'unauthenticated' };
  if (typeof input.tenantId !== 'string' || input.tenantId === '') return { ok: false, code: 'invalid-argument' };
  if (!input.userDoc || input.userDoc.disabled === true) return { ok: false, code: 'permission-denied' };
  if (!(input.userDoc.tenants ?? []).includes(input.tenantId)) return { ok: false, code: 'permission-denied' };
  if (input.codesLastHour >= CODE_LIMIT_PER_HOUR) return { ok: false, code: 'resource-exhausted' };
  return { ok: true, tenantId: input.tenantId };
}

export type RedeemRefusal = 'invalid-argument' | 'not-found' | 'deadline-exceeded' | 'permission-denied';

/**
 * Is the stored code (already removed by the caller's transaction) good for this tenant now?
 * A wrong tenant reads like an unknown code, so a redeem tells nothing about other tenants' codes.
 */
export function decideRedeem(input: { stored?: LoginCodeDoc; tenantId: unknown; now: number; userDoc?: UserDoc; authDisabled?: boolean }): { ok: true; uid: string } | { ok: false; code: RedeemRefusal } {
  if (typeof input.tenantId !== 'string' || input.tenantId === '') return { ok: false, code: 'invalid-argument' };
  const stored = input.stored;
  if (!stored || stored.tenantId !== input.tenantId) return { ok: false, code: 'not-found' };
  if (input.now >= stored.expiresAt) return { ok: false, code: 'deadline-exceeded' };
  if (!input.userDoc || input.userDoc.disabled === true || input.authDisabled === true) return { ok: false, code: 'permission-denied' };
  if (!(input.userDoc.tenants ?? []).includes(input.tenantId)) return { ok: false, code: 'permission-denied' };
  return { ok: true, uid: stored.uid };
}

// ── Redeem throttle ──────────────────────────────────────────────────────────────────────────────
// The redeem is unauthenticated, so there is no uid to throttle by. A single global counter of
// `not-found` refusals (the only outcome a guess produces) pauses every redeem once it is exceeded
// within the window. Under attack this also pauses honest Macs for a few minutes — an accepted
// trade-off: the person simply tries again, and the code is not burned while paused.

/** Server-only doc (no client rule = default deny). */
export const REDEEM_THROTTLE_DOC = 'rate-limits/fileSyncLoginRedeemFailures';
/** Unknown-code refusals allowed per window, across all callers. */
export const REDEEM_FAIL_LIMIT = 30;
/** Length of the redeem failure window; also how long a pause lasts at most. */
export const REDEEM_FAIL_WINDOW_MILLIS = 15 * 60 * 1000;

export interface RedeemThrottleState { windowStart: number; count: number }

/** Is redeeming paused right now? Only a window that has not ended yet counts. */
export function isRedeemThrottled(state: RedeemThrottleState | undefined, now: number): boolean {
  if (!state || now - state.windowStart >= REDEEM_FAIL_WINDOW_MILLIS) return false;
  return state.count >= REDEEM_FAIL_LIMIT;
}

/**
 * The state after one more unknown-code refusal. `tripped` is true exactly once per window — on the
 * refusal that reaches the limit — so the caller logs one alertable error per burst, not one per guess.
 */
export function recordRedeemFailure(state: RedeemThrottleState | undefined, now: number): { next: RedeemThrottleState; tripped: boolean } {
  const fresh = !state || now - state.windowStart >= REDEEM_FAIL_WINDOW_MILLIS;
  const next = fresh ? { windowStart: now, count: 1 } : { windowStart: state.windowStart, count: state.count + 1 };
  return { next, tripped: next.count === REDEEM_FAIL_LIMIT };
}
