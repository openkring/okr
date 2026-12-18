// apps/functions/src/auth/delete-my-login.ts
//
// «Konto löschen» for one tenant (spec 1.179 §9.1, Apple 5.1.1(v)): the caller deletes their own login in the
// tenant they are signed in to. What else happens is the tenant's choice, `app-config.accountDeletion`:
//
// - `none`    — the login only. Person, addresses and membership stay as the tenant's record.
// - `request` — the same, and the tenant's office gets a cancellation request by mail (the member admins end
//               the membership; ending it is not done here).
// - `delete`  — the client runs the self-service erasure (`eraseMyData`); this callable is its fallback when the
//               erasure is blocked (an active membership, an open invoice, …), so a login can always be deleted.
//
// The login: the device push tokens of the account and their Matrix pushers, the `users/{uid}` doc with its
// sub-collections, and the Firebase Auth account. A `users` doc that also names other tenants keeps the login
// and loses only this tenant. The Matrix account belongs to the person and stays (other tenants use it). A
// deleted login can be opened again by the tenant (`syncPersonAccount` 'open').

import { HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import { ACCOUNT_DELETION_MODES, AppConfigCollection, UserCollection } from '@okr/shared-models';
import type { AccountDeletionMode } from '@okr/shared-models';
import { DateFormat, getTodayStr, pusherAppIdFor } from '@okr/shared-util-core';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { isSyntheticLoginEmail } from '@okr/user-util';

import { checkRateLimit, matrixAdminToken, PUSH_APP_ID } from '../matrix-simple/shared';
import { removeMatrixPushers } from '../matrix-simple/push';
import { effectiveProvider, sendEmailViaProvider } from './email-transport';
import { getAppEmailConfig } from './email-templates';

import { onSecureCall } from '../_shared/secure-call';
const CF_NAME = 'deleteMyLogin';

const MAIL_SECRETS = ['MAILGUN_SMTP_PASSWORD', 'MAILTRAP_APIKEY', 'NETZONE_SMTP_PASSWORD', 'MAILTRAP_TEST_USER', 'MAILTRAP_TEST_PASS'];

export interface DeleteMyLoginResponse {
  /** The tenant's mode, so the app can say what happened (`request`: «Deine Kündigung ist eingegangen»). */
  mode: AccountDeletionMode;
}

/** The tenant's mode; an unknown or missing value is `none` (the least that satisfies Apple). */
export function accountDeletionModeOf(config: Record<string, unknown> | undefined): AccountDeletionMode {
  const raw = config?.['accountDeletion'];
  return ACCOUNT_DELETION_MODES.includes(raw as AccountDeletionMode) ? raw as AccountDeletionMode : 'none';
}

/**
 * What happens to the `users` doc: `detach` when it names other tenants too (the login serves them), `delete`
 * otherwise. `refuse` when the doc does not belong to the tenant at all.
 */
export function loginDeletionPlan(tenants: unknown, tenantId: string): 'delete' | 'detach' | 'refuse' {
  const list = Array.isArray(tenants) ? tenants.filter((t): t is string => typeof t === 'string') : [];
  if (!tenantId || !list.includes(tenantId)) return 'refuse';
  return list.some((t) => t !== tenantId) ? 'detach' : 'delete';
}

/** The pusher app_ids to remove for a pushkey: the portal's tenant id always, the shared id only when no other account holds the token. */
export function pusherAppIdsToRemove(tenantId: string, sharedWithOtherAccount: boolean): (string | undefined)[] {
  const portalId = pusherAppIdFor(tenantId, true);
  if (sharedWithOtherAccount) return portalId === PUSH_APP_ID ? [] : [portalId];
  return [undefined]; // any app_id: the device token is this account's alone
}

export function escapeMailText(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** The office's cancellation request. Names the person: the office has to find the membership to end it. */
export function renderCancellationRequest(appName: string, personName: string, loginEmail: string, today: string): { subject: string; html: string } {
  const who = escapeMailText(personName || 'Ein Mitglied');
  const mail = loginEmail ? ` (${escapeMailText(loginEmail)})` : '';
  return {
    subject: `Kündigung über die App: ${(personName || 'Mitglied').replace(/[\r\n]+/g, ' ')}`,
    html: [
      `<p>${who}${mail} hat am ${escapeMailText(today)} in der App ${escapeMailText(appName)} das Konto gelöscht `,
      'und die Kündigung der Mitgliedschaft beantragt.</p>',
      '<p>Das Login ist bereits gelöscht. Person, Adressen und Mitgliedschaft sind unverändert: ',
      'bitte beende die Mitgliedschaft und bestätige der Person die Kündigung.</p>',
    ].join(''),
  };
}

async function removePushRegistrations(db: Firestore, uid: string, tenantId: string): Promise<void> {
  const tokenDocs = await db.collection(UserCollection).doc(uid).collection('fcmTokens').get();
  for (const doc of tokenDocs.docs) {
    const token = String(doc.data()['token'] ?? '');
    try {
      if (token) {
        const holders = await db.collectionGroup('fcmTokens').where('token', '==', token).limit(5).get();
        const shared = holders.docs.some((d) => d.ref.parent.parent?.id !== uid);
        for (const appId of pusherAppIdsToRemove(tenantId, shared)) {
          await removeMatrixPushers(uid, [token], CF_NAME, appId);
        }
      }
    } catch (err) {
      // no Matrix account, Synapse down: the pusher dies with the token at the next push (FCM not-registered)
      logger.warn(`${CF_NAME}: Matrix pusher removal failed (ignored):`, err);
    }
    await doc.ref.delete();
  }
}

async function sendCancellationRequest(tenantId: string, config: Record<string, unknown> | undefined, personKey: string, loginEmail: string): Promise<void> {
  const to = String(config?.['opEmail'] ?? '') || String(config?.['dpoEmail'] ?? '');
  if (!to) {
    logger.warn(`${CF_NAME}: tenant ${tenantId} has no opEmail/dpoEmail — the cancellation request is only in the activity log.`);
    return;
  }
  try {
    const person = personKey ? (await getFirestore().collection('persons').doc(personKey).get()).data() : undefined;
    const personName = [person?.['firstName'], person?.['lastName']].filter((n) => typeof n === 'string' && n).join(' ');
    const { appName, from } = await getAppEmailConfig(tenantId);
    const today = getTodayStr(DateFormat.ViewDate);
    const { subject, html } = renderCancellationRequest(appName, personName, loginEmail, today);
    await sendEmailViaProvider(effectiveProvider(config?.['emailProvider']), { from, to: [to], subject, html });
  } catch (err) {
    logger.error(`${CF_NAME}: cancellation mail to tenant ${tenantId} failed`, err);
  }
}

async function logSelfDeletion(tenantId: string, payload: Record<string, unknown>): Promise<void> {
  try {
    const timestamp = getTodayStr(DateFormat.StoreDateTime);
    await getFirestore().collection('activities').add({
      tenants: [tenantId], isArchived: false, timestamp, scope: 'user', action: 'delete', roleNeeded: 'admin',
      payload: JSON.stringify(payload),
      author: { key: 'system', name1: 'System', name2: '', modelType: 'user', type: '', subType: '', label: 'System' },
      index: `t:${timestamp} c:user a:delete p:System`,
      createdAt: FieldValue.serverTimestamp(),
    });
  } catch (err) {
    logger.error(`${CF_NAME}: could not write activity`, err);
  }
}

/** Input: { tenantId } — the tenant the app is signed in to; it must be one of the caller's `users` doc tenants. */
export const deleteMyLogin = onSecureCall('deleteMyLogin',
  { cors: true, region: 'europe-west6', enforceAppCheck: true, secrets: [matrixAdminToken, ...MAIL_SECRETS] },
  async (request): Promise<DeleteMyLoginResponse> => {
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    const uid = request.auth?.uid ?? '';
    checkRateLimit(uid, CF_NAME, 3);
    const tenantId = String((request.data as { tenantId?: unknown } | undefined)?.tenantId ?? '');

    const db = getFirestore();
    const userRef = db.collection(UserCollection).doc(uid);
    const user = (await userRef.get()).data();
    const plan = loginDeletionPlan(user?.['tenants'], tenantId);
    if (plan === 'refuse') throw new HttpsError('permission-denied', 'The login does not belong to this tenant.');
    const personKey = String(user?.['personKey'] ?? '');

    const config = (await db.collection(AppConfigCollection).doc(tenantId).get()).data();
    const mode = accountDeletionModeOf(config);
    const authUser = await getAuth().getUser(uid).catch(() => undefined);
    const loginEmail = authUser?.email && !isSyntheticLoginEmail(authUser.email) ? authUser.email : '';

    await removePushRegistrations(db, uid, tenantId);
    if (plan === 'detach') {
      await userRef.update({ tenants: FieldValue.arrayRemove(tenantId) });
    } else {
      await db.recursiveDelete(userRef);
      await getAuth().deleteUser(uid).catch((err: { code?: string }) => {
        if (err?.code !== 'auth/user-not-found') throw err;
      });
    }
    await logSelfDeletion(tenantId, { personKey, uid, by: 'self', mode, plan });
    if (mode === 'request') await sendCancellationRequest(tenantId, config, personKey, loginEmail);

    logger.info(`${CF_NAME}: tenant=${tenantId} mode=${mode} plan=${plan}`);
    return { mode };
  },
);
