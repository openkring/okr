import { SERVER_BADGE_MAX } from './server-badge-ledger.util';

/**
 * Push and badge in the iOS portal (spec 1.179 §7, design 2026-12-13-kring-portal-push-badge-design).
 *
 * The portal holds one account per tenant on one device, and all of them share one FCM token. The
 * server ledger `users/{uid}/badge/counts` is per account and so already per tenant; the app icon
 * shows the DEVICE sum: every account whose `fcmTokens` hold the device's token (the device group).
 * Pure functions, shared by the Cloud Functions and the app.
 */

/** The Matrix pusher `app_id` of every app (Synapse keys a pusher by Matrix user + app_id + pushkey). */
export const MATRIX_PUSH_APP_ID = 'bkaiser.scs.chat';

/** Synapse caps `app_id` at 64 characters. */
const MAX_APP_ID = 64;

/**
 * The pusher `app_id` of an app. Tenant apps keep the shared id. The portal registers one pusher per
 * tenant with the SAME pushkey: under one app_id the second tenant of a person would replace the
 * first's pusher (and its `data.uid`, `data.tenantId`), so the portal appends the tenant.
 */
export function pusherAppIdFor(tenantId: string | undefined, portal: boolean): string {
  if (!portal || !tenantId) return MATRIX_PUSH_APP_ID;
  const id = `${MATRIX_PUSH_APP_ID}.${tenantId}`;
  return id.length <= MAX_APP_ID ? id : MATRIX_PUSH_APP_ID;
}

/** Whether a pusher belongs to our apps: the shared id or a portal tenant's id. */
export function isOkrPusherAppId(appId: string | undefined | null): boolean {
  if (!appId) return true; // a device without app_id is delivered as before
  return appId === MATRIX_PUSH_APP_ID || (appId.startsWith(`${MATRIX_PUSH_APP_ID}.`) && appId.length > MATRIX_PUSH_APP_ID.length + 1);
}

/** The accounts per token: `rows` are `fcmTokens` docs found by token (collection group). */
export function groupUidsByToken(rows: { token: string; uid: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { token, uid } of rows) {
    if (!token || !uid) continue;
    const list = out.get(token) ?? [];
    if (!list.includes(uid)) list.push(uid);
    out.set(token, list);
  }
  return out;
}

/**
 * The badge of a device: the sum of its accounts' ledger sums. Accounts whose ledger the app has not
 * written yet (`undefined`) are left out; when none is known the badge is unknown (`undefined`, never
 * a guess). Clamped like a single ledger sum.
 */
export function deviceBadgeSum(uids: string[], sums: Map<string, number | undefined>): number | undefined {
  let known = false;
  let total = 0;
  for (const uid of new Set(uids)) {
    const sum = sums.get(uid);
    if (sum === undefined || !Number.isFinite(sum)) continue;
    known = true;
    total += Math.max(0, Math.trunc(sum));
  }
  return known ? Math.min(total, SERVER_BADGE_MAX) : undefined;
}

/** What a tap on a push does in the app (spec 1.179 §7). */
export type PushTapTarget = { kind: 'navigate'; url: string } | { kind: 'switch'; url: string } | { kind: 'none' };

/**
 * A tap on a push: in the portal a push of another tenant reloads into that tenant at the push's
 * url (`?tenant=<id>`, the tenant-link path `consumeTenantQueryParam` handles before bootstrap);
 * otherwise the url opens in the shown tenant. Only an app-relative url is followed.
 */
export function pushTapTarget(
  data: Record<string, unknown> | undefined,
  currentTenantId: string,
  portal: boolean,
  isValidTenant: (id: string) => boolean,
): PushTapTarget {
  const url = typeof data?.['url'] === 'string' ? data['url'] : '';
  const tenantId = typeof data?.['tenantId'] === 'string' ? data['tenantId'] : '';
  const relative = url.startsWith('/') && !url.startsWith('//') ? url : '';
  if (portal && tenantId && tenantId !== currentTenantId && isValidTenant(tenantId)) {
    return { kind: 'switch', url: withTenantParam(relative || '/', tenantId) };
  }
  return relative ? { kind: 'navigate', url: relative } : { kind: 'none' };
}

/** `url` with `tenant=<id>` as its only tenant parameter (a hash stays at the end). */
export function withTenantParam(url: string, tenantId: string): string {
  const hashAt = url.indexOf('#');
  const hash = hashAt >= 0 ? url.substring(hashAt) : '';
  const beforeHash = hashAt >= 0 ? url.substring(0, hashAt) : url;
  const queryAt = beforeHash.indexOf('?');
  const path = queryAt >= 0 ? beforeHash.substring(0, queryAt) : beforeHash;
  const params = new URLSearchParams(queryAt >= 0 ? beforeHash.substring(queryAt + 1) : '');
  params.delete('tenant');
  params.set('tenant', tenantId);
  return `${path}?${params.toString()}${hash}`;
}

/** The delivered notifications of one tenant (its `data.tenantId`), e.g. to clear them on its logout. */
export function deliveredOfTenant<T extends { data?: unknown }>(list: T[], tenantId: string): T[] {
  return list.filter((n) => {
    const data = n.data as { tenantId?: unknown } | null | undefined;
    return !!data && typeof data === 'object' && data.tenantId === tenantId;
  });
}

/**
 * The icon badge of the portal while a tenant is open: its own live total plus the other tenants'
 * counts as the server last reported them. `undefined` while the own total is unknown.
 */
export function portalIconBadge(own: number | undefined, others: Record<string, number | null>, currentTenantId: string): number | undefined {
  if (own === undefined) return undefined;
  let total = own;
  for (const [tenantId, count] of Object.entries(others)) {
    if (tenantId === currentTenantId || typeof count !== 'number' || !Number.isFinite(count)) continue;
    total += Math.max(0, Math.trunc(count));
  }
  return Math.min(total, SERVER_BADGE_MAX);
}
