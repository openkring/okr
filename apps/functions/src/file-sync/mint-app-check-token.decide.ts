// apps/functions/src/file-sync/mint-app-check-token.decide.ts
//
// The pure decision of mintFileSyncAppCheckToken (spec 1.190 §5.3). No Firebase here — see the spec file.

import type { Roles } from '@okr/shared-models';

/** Calls per uid per hour. The sync program asks about once an hour, so this is generous. */
export const MINT_LIMIT_PER_HOUR = 30;
/** Lifetime of a minted App Check token. */
export const MINT_TTL_MILLIS = 60 * 60 * 1000;
/** Length of the rate-limit window. */
export const MINT_WINDOW_MILLIS = 60 * 60 * 1000;

export type MintRefusal = 'unauthenticated' | 'permission-denied' | 'failed-precondition' | 'resource-exhausted';

/**
 * @param uid               the caller's uid from the callable auth; undefined when not signed in
 * @param userDoc           users/{uid}; undefined when that doc does not exist
 * @param callsLastHour     mints counted in the current window, before this call
 * @param appIdConfigured   the FILE_SYNC_APP_ID constant is non-empty
 *
 * A missing `disabled` field (legacy docs skip model defaults) means enabled; only admins get a token. The caller is checked
 * before the configuration, so an anonymous request learns nothing about the deployment.
 */
export function decideMint(input: {
  uid?: string;
  userDoc?: { tenants?: string[]; disabled?: boolean; roles?: Roles };
  callsLastHour: number;
  appIdConfigured: boolean;
}): { ok: true } | { ok: false; code: MintRefusal } {
  if (!input.uid) return { ok: false, code: 'unauthenticated' };
  if (!input.userDoc || input.userDoc.disabled === true) return { ok: false, code: 'permission-denied' };
  // admin tool for now (2026-12-02 design): a Mac a member connected earlier stops syncing
  if (input.userDoc.roles?.admin !== true) return { ok: false, code: 'permission-denied' };
  if (!input.appIdConfigured) return { ok: false, code: 'failed-precondition' };
  if (input.callsLastHour >= MINT_LIMIT_PER_HOUR) return { ok: false, code: 'resource-exhausted' };
  return { ok: true };
}
