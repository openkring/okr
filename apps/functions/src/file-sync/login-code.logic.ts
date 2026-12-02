// apps/functions/src/file-sync/login-code.logic.ts
//
// Connecting a Mac to the file sync (spec 1.190 §5.3): Firebase Auth enforces App Check on every
// sign-in, so the Mac program cannot sign in on its own. An admin fetches a one-time code in the
// app (createFileSyncLoginCode, App Check enforced, admins only) and the program trades it for a custom token
// plus an App Check token (redeemFileSyncLoginCode). The pure parts live here — no Firebase.

import { createHash, randomInt } from 'node:crypto';

import type { Roles } from '@okr/shared-models';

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

/** The fields of `users/{uid}` the decisions read; roles come from the doc, never from claims. */
export type UserDoc = { tenants?: string[]; disabled?: boolean; roles?: Roles };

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
  // owner/admin tool for now (2026-12-02 design): members get no code
  if (input.userDoc.roles?.admin !== true) return { ok: false, code: 'permission-denied' };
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
  // a code created before the admin gate, or by someone no longer admin, is refused too
  if (input.userDoc.roles?.admin !== true) return { ok: false, code: 'permission-denied' };
  return { ok: true, uid: stored.uid };
}

// ── Redeem throttle ──────────────────────────────────────────────────────────────────────────────
// The redeem is unauthenticated, so there is no uid to throttle by. Every redeem first reserves a
// slot — per client IP, then in a global backstop — atomically (`checkRateLimit`, fail closed), and
// gives it back unless the outcome was `not-found`, the only outcome a guess produces. So only wrong
// codes use up the limits, and concurrent guesses cannot slip past a check-then-count gap. The
// reservation comes before the code is read, so a refused redeem never burns a valid code.
// The per-IP limit stops one caller (an IPv6 caller by its /64, the block one customer holds); the
// backstop per tenant bounds guesses spread over many IPs. A guess can only match a code issued for
// the tenant it names, so counting per tenant still bounds guessing, and an attack on one tenant
// pauses only that tenant's Macs, for at most one window — kept high, so only an attack trips it.

/** Fixed window of both redeem limits (`_rateLimits`, Admin SDK only). */
export const REDEEM_WINDOW_MILLIS = 15 * 60 * 1000;
/** Wrong codes per client IP per window: plenty for typos. */
export const REDEEM_LIMIT_PER_IP = { bucket: 'fileSyncRedeemIp', limit: 10, windowMs: REDEEM_WINDOW_MILLIS, failClosed: true as const };
/** Wrong codes per tenant across all callers per window: a backstop, far above honest use. */
export const REDEEM_LIMIT_PER_TENANT = { bucket: 'fileSyncRedeemTenant', limit: 200, windowMs: REDEEM_WINDOW_MILLIS, failClosed: true as const };

/**
 * The per-IP limit key: an IPv4 address as is, an IPv6 address by its /64 prefix (one customer
 * usually holds a whole /64, so the full address would hand a caller 2^64 keys). IPv4-mapped IPv6
 * counts as IPv4; anything else (e.g. 'unknown') is used as is.
 */
export function redeemIpKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const hextets = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  if (hextets.length !== 8 || hextets.some((h) => !/^[0-9a-f]{1,4}$/.test(h))) return ip;
  return `${hextets.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Does this redeem outcome keep its reserved slots? Only an unknown code (a possible guess) does. */
export function keepsRedeemReservation(outcome: RedeemRefusal | 'ok' | 'failed-precondition' | 'unavailable'): boolean {
  return outcome === 'not-found';
}

/**
 * The reservation that used the last slot of a tenant's window: log one alertable error per burst
 * there, not one per guess.
 */
export function isRedeemBurst(reservation: { allowed: boolean; remaining: number }): boolean {
  return reservation.allowed && reservation.remaining === 0;
}
