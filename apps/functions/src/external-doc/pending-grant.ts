// A Google grant between the OAuth callback and connectFinish. The callback cannot know who is in the browser, so it
// parks the sealed refresh token under a one-time grant code; only the signed-in initiator (state uid) activates it.
// Stored server-only in provider-tokens (rules deny every client); the doc id is a hash, never the code itself.
import { createHash, randomBytes } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { ProviderTokenCollection } from '@okr/shared-models';

/** A grant code is valid this long; the half-hourly job deletes older pending grants. */
export const PENDING_GRANT_TTL_MS = 10 * 60_000;
const PREFIX = 'pending_';

export interface PendingGrantDoc {
  /** Refresh token sealed with EXTDOC_TOKEN_KEY, aad = connectionKey. */
  sealed: string;
  connectionKey: string;
  uid: string;
  tenantId: string;
  email: string;
  scopes: string[];
  /** ms since epoch */
  expiresAt: number;
}

/** 32 random bytes, base64url (43 chars). */
export function newGrantCode(): string {
  return randomBytes(32).toString('base64url');
}

export function isGrantCode(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
}

/** provider-tokens doc id of a grant code. */
export function pendingGrantId(code: string): string {
  return `${PREFIX}${createHash('sha256').update(code).digest('hex')}`;
}

/** Reads AND deletes a pending grant in one transaction (one-time use); undefined when there is none. */
export function takePendingGrant(id: string): Promise<PendingGrantDoc | undefined> {
  const db = getFirestore();
  const doc = db.collection(ProviderTokenCollection).doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(doc);
    if (!snap.exists) return undefined;
    tx.delete(doc);
    return snap.data() as PendingGrantDoc;
  });
}
