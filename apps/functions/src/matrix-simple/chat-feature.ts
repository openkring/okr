// apps/functions/src/matrix-simple/chat-feature.ts
//
// Whether a tenant switched the `chat` feature off (`app-config/{tenantId}.enabledFeatures`).
// The app no longer starts Matrix in such a tenant; the server must not push chat into it either,
// because installed builds from before that change still register Matrix pushers.

import { getFirestore } from 'firebase-admin/firestore';
import { BoundedTtlCache } from './shared';

/** The block id of chat in the feature catalogue (`@okr/chat-util` CHAT_FEATURE_ID). */
const CHAT_FEATURE_ID = 'chat';

const CHAT_OFF_TTL_MS = 5 * 60_000;
const CHAT_OFF_FAILURE_TTL_MS = 10_000;
const chatOffCache = new BoundedTtlCache<boolean>(200, CHAT_OFF_TTL_MS);

/**
 * Chat is off only when `enabledFeatures` is a list without `chat`. A missing field is a legacy
 * doc that means «every non-internal block» (D-BB-10), so chat is on there.
 */
export function isChatOffIn(enabledFeatures: unknown): boolean {
  return Array.isArray(enabledFeatures) && !enabledFeatures.includes(CHAT_FEATURE_ID);
}

/**
 * Whether chat is off in `tenantId`, cached per instance for 5 minutes. Fails open: a missing
 * tenant id, a missing app-config or a read error answers false (chat stays on), so a Firestore
 * hiccup never drops chat pushes in tenants that use chat.
 */
export async function isChatOffForTenant(tenantId: string | undefined, now = Date.now()): Promise<boolean> {
  if (!tenantId) return false;
  const hit = chatOffCache.get(tenantId, now);
  if (hit) return hit.value;
  try {
    const snap = await getFirestore().collection('app-config').doc(tenantId).get();
    const off = isChatOffIn(snap.data()?.['enabledFeatures']);
    chatOffCache.set(tenantId, off, now);
    return off;
  } catch (err) {
    console.warn(`isChatOffForTenant: cannot read app-config/${tenantId}, treating chat as on:`, err);
    chatOffCache.set(tenantId, false, now, CHAT_OFF_FAILURE_TTL_MS);
    return false;
  }
}
