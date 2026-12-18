import { Capacitor } from '@capacitor/core';
import type { AlertController } from '@ionic/angular';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';
import { browse } from '@okr/shared-ui';
import { fill } from '@okr/shared-util-core';
import { HANDOFF_PATH, handoffUrl } from '@okr/auth-util';
import { chooseTenant } from '@okr/aoc-util';

/**
 * Switching apps without signing in again (2026-12-18). Two logins of the person switch freely once
 * they are linked; the first switch links them with the target login's password, typed HERE, in the
 * person's own session (tenant-handoff.logic.ts in the functions explains why not on the target's
 * login page). Without a code the target app simply shows its login, as before.
 */
export type HandoffResult =
  | { code: string }
  | { error: 'password-required' | 'wrong-password' | 'too-many-attempts' | 'failed' };

/** A one-time code for the person's own login in `tenantId`; `password` links the two logins first. Never throws. */
export async function createHandoffCode(tenantId: string, password?: string): Promise<HandoffResult> {
  try {
    const fn = httpsCallable<{ tenantId: string; password?: string }, { code: string }>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'createTenantHandoff');
    return { code: (await fn(password ? { tenantId, password } : { tenantId })).data.code };
  } catch (ex) {
    const message = (ex as { message?: string }).message ?? '';
    if (message === 'password-required' || message === 'wrong-password' || message === 'too-many-attempts') return { error: message };
    console.warn('createHandoffCode: no handoff, the target app asks for its login', ex);
    return { error: 'failed' };
  }
}

/** The person mistyped or is locked out: nothing opens, the caller tells them. Anything else still opens the app. */
export function isPasswordProblem(result: HandoffResult): boolean {
  return 'error' in result && (result.error === 'wrong-password' || result.error === 'too-many-attempts');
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
 * The portal (runtime mode, spec 1.179): store the tenant and reload into it, signed in through a handoff
 * code when `handoff` is set (no session there yet, one here). The code is minted BEFORE the tenant is
 * stored: it needs the current tenant's login. A password problem switches nothing.
 */
export async function switchPortalTenant(tenantId: string, handoff: boolean, password?: string): Promise<HandoffResult | undefined> {
  const result = handoff ? await createHandoffCode(tenantId, password) : undefined;
  if (result && isPasswordProblem(result)) return result;
  const storage = deviceStorage();
  if (!storage || !chooseTenant(storage, tenantId, Date.now())) return result;
  globalThis.location.replace(result && 'code' in result ? `${HANDOFF_PATH}#code=${encodeURIComponent(result.code)}` : '/');
  return result;
}

/**
 * A tenant app of its own origin: open it, signed in when a code comes back. Call it synchronously
 * inside the tap (or the alert button's handler): on the web the tab is opened right away and pointed
 * at the target once the code is there — Safari blocks a window.open that follows an await.
 * `withCode: false` opens the app at its login, as before. A password problem closes the tab again.
 */
export async function openTenantApp(tenantId: string, appUrl: string, withCode = true, password?: string): Promise<HandoffResult | undefined> {
  const tab = Capacitor.getPlatform() === 'web' ? globalThis.open('', '_blank') : null;
  const result = withCode ? await createHandoffCode(tenantId, password) : undefined;
  if (result && isPasswordProblem(result)) {
    tab?.close();
    return result;
  }
  const url = result && 'code' in result ? handoffUrl(appUrl, result.code) : appUrl;
  if (tab) {
    tab.opener = null;
    tab.location.href = url;
  } else {
    await browse(url);
  }
  return result;
}

export interface LinkPromptLabels {
  title: string;
  message: string;
  placeholder: string;
  link: string;
  plain: string;
  cancel: string;
}

/**
 * The first switch to a login that is not linked yet: asks for its password. `onLink` / `onPlain` run
 * inside the button's click (so they may open a tab); «In der App anmelden» opens the app at its
 * login, for a login without password (passkey only) or a person who would rather sign in there.
 */
export async function promptLink(
  alertController: AlertController, labels: LinkPromptLabels, appName: string,
  onLink: (password: string) => void, onPlain: () => void,
): Promise<void> {
  const alert = await alertController.create({
    header: fill(labels.title, { app: appName }),
    message: fill(labels.message, { app: appName }),
    inputs: [{ name: 'password', type: 'password', placeholder: labels.placeholder, attributes: { autocomplete: 'current-password' } }],
    buttons: [
      { text: labels.cancel, role: 'cancel' },
      { text: labels.plain, handler: () => { onPlain(); } },
      {
        text: labels.link,
        role: 'confirm',
        handler: (values: { password?: string }) => {
          const password = values?.password ?? '';
          if (!password) return false;   // keep the alert open until a password is typed
          onLink(password);
          return true;
        },
      },
    ],
  });
  await alert.present();
}

export interface SwitchRequest {
  alertController: AlertController;
  toast: (message: string) => void;
  labels: LinkPromptLabels & { wrongPassword: string; tooManyAttempts: string };
  isPortal: boolean;
  /** whether the server already reported the login there as linked (listMyLoginTenants.linked) */
  linked: boolean;
  tenantId: string;
  appName: string;
  appUrl: string;
  /** a password made the link: the caller may treat the tenant as linked from now on */
  onLinked: (tenantId: string) => void;
}

/**
 * The switch itself, for the switcher and the portal chooser. Call it synchronously inside the tap:
 * a linked login opens at once (signed in), any other first asks for its password (promptLink).
 */
export function switchToTenant(r: SwitchRequest): void {
  const open = (withCode: boolean, password?: string): Promise<HandoffResult | undefined> =>
    r.isPortal ? switchPortalTenant(r.tenantId, withCode, password) : openTenantApp(r.tenantId, r.appUrl, withCode, password);
  if (r.linked) {
    void open(true);
    return;
  }
  void promptLink(r.alertController, r.labels, r.appName,
    (password) => {
      void open(true, password).then((result) => {
        if (!result) return;
        if ('code' in result) r.onLinked(r.tenantId);
        else if (result.error === 'wrong-password') r.toast(r.labels.wrongPassword);
        else if (result.error === 'too-many-attempts') r.toast(r.labels.tooManyAttempts);
      });
    },
    () => { void open(false); });
}
