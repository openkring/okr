// apps/functions/src/publicApi/rateLimit.ts
//
// Best-effort fixed-window rate limiting for the public, unauthenticated API
// (M-7 hardening). A route that relays email through the provider could, without
// a limit, be abused as a spam relay or to run up cost. App Check is not
// available on the plain-HTML static sites, so we throttle by client IP (raises
// the bar against casual abuse). See `clientIp` (directly called routes) and
// `hostingClientIp` (routes behind a Firebase Hosting rewrite, still spoofable).
//
// Counters live in `_rateLimits` (Admin-SDK only; client read/write denied in
// firestore.rules). Each doc carries `expiresAt` (the window's end); the Firestore
// TTL policy on `_rateLimits.expiresAt` (ACTIVE since 2026-12-02) purges stale buckets.
// Docs without `expiresAt` (e.g. pdf/rate-limiter's `docGen_*`) are never purged.

import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import type { DocumentReference } from 'firebase-admin/firestore';
import { createHash } from 'crypto';
import type { Request } from 'express';

import { trustedClientIp } from '../forms/client-ip';

export interface RateLimitOptions {
  limit: number;      // max requests allowed per window
  windowMs: number;   // window length in milliseconds
  /** on a datastore error deny (`allowed: false`, `unavailable: true`) instead of failing open — for brute-force guards */
  failClosed?: boolean;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  /** set only when a failClosed check could not reach the datastore */
  unavailable?: boolean;
}

/**
 * The client IP for routes called DIRECTLY on the function's own URL (cloudfunctions.net): the
 * rightmost public `X-Forwarded-For` entry, i.e. the one Google's front end appended. Entries the
 * caller wrote come before it, so changing the header does not change the rate-limit bucket.
 *
 * Do not use it behind a Firebase Hosting rewrite: the last hop is a shared Google proxy, which
 * would put unrelated visitors in one bucket. Use `hostingClientIp` there.
 */
export function clientIp(req: Request): string {
  return trustedClientIp(req.headers['x-forwarded-for'], req.ip);
}

/**
 * The client IP for routes reached through a Firebase Hosting rewrite (`/s/**`): the LEFTMOST
 * `X-Forwarded-For` entry. The caller controls it, so it is best effort only, never a security
 * boundary. `trustedClientIp` is no replacement: the request logs of `/s/**` (2026-12) show only
 * Google proxy addresses as the peer (66.249.x, 74.125.x, 142.250.x), changing per request and
 * public, so it would return the proxy instead of the visitor.
 */
export function hostingClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (raw) {
    const first = raw.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.ip || 'unknown';
}

/**
 * The counter document of `bucket:key` (the key is hashed: it may be an IP or a token hash).
 * The one place that derives the doc id, shared by check and refund so they cannot drift.
 */
export function rateLimitRef(bucket: string, key: string): DocumentReference {
  const hashed = createHash('sha256').update(key).digest('hex').slice(0, 32);
  return getFirestore().collection('_rateLimits').doc(`${bucket}_${hashed}`);
}

/**
 * Atomically increment a fixed-window counter for `bucket:key`. Returns whether
 * the request is allowed. Fails OPEN (allows the request) on a transient
 * datastore error so a Firestore blip cannot take a public route fully offline.
 */
export async function checkRateLimit(
  bucket: string,
  key: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  const db = getFirestore();
  const ref = rateLimitRef(bucket, key);
  const now = Date.now();

  try {
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : undefined;
      const windowStart = data ? (data['windowStart'] as Timestamp).toMillis() : 0;
      const count = data ? (data['count'] as number) : 0;

      if (!data || now - windowStart >= opts.windowMs) {
        tx.set(ref, {
          count: 1,
          windowStart: Timestamp.fromMillis(now),
          expiresAt: Timestamp.fromMillis(now + opts.windowMs),
        });
        return { allowed: true, remaining: opts.limit - 1, retryAfterMs: 0 };
      }

      if (count >= opts.limit) {
        return { allowed: false, remaining: 0, retryAfterMs: opts.windowMs - (now - windowStart) };
      }

      tx.update(ref, { count: count + 1 });
      return { allowed: true, remaining: opts.limit - (count + 1), retryAfterMs: 0 };
    });
  } catch {
    if (opts.failClosed) return { allowed: false, remaining: 0, retryAfterMs: 0, unavailable: true };
    // Fail open: never let a datastore error block legitimate submissions.
    return { allowed: true, remaining: opts.limit, retryAfterMs: 0 };
  }
}

/**
 * Gives back one hit of `bucket:key` within its CURRENT window (never below 0; a lapsed window
 * or a missing counter is left alone). For limits that reserve before an attempt and count only
 * failures: reserve with `checkRateLimit` (atomic, so concurrent attempts cannot slip past),
 * refund when the attempt succeeded. Best effort: a datastore error is swallowed.
 */
export async function refundRateLimit(bucket: string, key: string): Promise<void> {
  const db = getFirestore();
  const ref = rateLimitRef(bucket, key);
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() : undefined;
      if (!data) return;
      const expiresAt = (data['expiresAt'] as Timestamp | undefined)?.toMillis() ?? 0;
      const count = (data['count'] as number | undefined) ?? 0;
      if (expiresAt <= Date.now() || count <= 0) return;
      tx.update(ref, { count: count - 1 });
    });
  } catch {
    // best effort — the window lapses on its own
  }
}
