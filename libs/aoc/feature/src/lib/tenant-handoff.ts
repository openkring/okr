import { Capacitor } from '@capacitor/core';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';
import { browse } from '@okr/shared-ui';
import { HANDOFF_PATH, handoffUrl } from '@okr/auth-util';
import { chooseTenant } from '@okr/aoc-util';

/**
 * Switching apps without signing in again (2026-12-18): a one-time code for the person's own login in
 * `tenantId`, or undefined when there is none (no login there, offline, refused). Never throws: without
 * a code the target app simply shows its login, as before.
 */
export async function createHandoffCode(tenantId: string): Promise<string | undefined> {
  try {
    const fn = httpsCallable<{ tenantId: string }, { code: string }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'createTenantHandoff');
    return (await fn({ tenantId })).data.code;
  } catch (ex) {
    console.warn('createHandoffCode: no handoff, the target app asks for its login', ex);
    return undefined;
  }
}

/** Never throws: reading `localStorage` itself throws where site data is blocked. */
function deviceStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The portal (runtime mode, spec 1.179): store the tenant and reload into it, signed in through a
 * handoff code when `handoff` is set (the caller knows there is no session there yet, and one here).
 */
export async function switchPortalTenant(tenantId: string, handoff: boolean): Promise<void> {
  const storage = deviceStorage();
  // the code is minted BEFORE the tenant is stored: it needs the current tenant's login
  const code = handoff ? await createHandoffCode(tenantId) : undefined;
  if (!storage || !chooseTenant(storage, tenantId, Date.now())) return;
  globalThis.location.replace(code ? `${HANDOFF_PATH}#code=${encodeURIComponent(code)}` : '/');
}

/**
 * A tenant app of its own origin: open it signed in. On the web the tab is opened inside the tap and
 * pointed at the target once the code is there — Safari blocks a window.open that follows an await.
 */
export async function openTenantApp(tenantId: string, appUrl: string): Promise<void> {
  const tab = Capacitor.getPlatform() === 'web' ? globalThis.open('', '_blank') : null;
  const code = await createHandoffCode(tenantId);
  const url = code ? handoffUrl(appUrl, code) : appUrl;
  if (tab) {
    tab.opener = null;
    tab.location.href = url;
  } else {
    await browse(url);
  }
}
