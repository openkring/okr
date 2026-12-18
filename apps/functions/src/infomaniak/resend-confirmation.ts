// Callable for the UI: asks Infomaniak to resend the confirmation mail of a role alias (spec 1.186). The API resends
// to every unconfirmed target of the redirection (R4), so the count is of the targets still unconfirmed.
import { HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { AppConfigCollection, MailAliasCollection, UserCollection } from '@okr/shared-models';
import { checkAppCheckToken, checkAuthentication } from '@okr/shared-util-functions';
import { createInfomaniakClient, describeError, infomaniakApiToken, InfomaniakError } from './infomaniak-client';

import { onSecureCall } from '../_shared/secure-call';
export interface ResendMailAliasConfirmationRequest { aliasKey: string }
export interface ResendMailAliasConfirmationResponse { resent: number }

export const resendMailAliasConfirmation = onSecureCall<ResendMailAliasConfirmationRequest, Promise<ResendMailAliasConfirmationResponse>>('resendMailAliasConfirmation',
  { region: 'europe-west6', enforceAppCheck: true, secrets: [infomaniakApiToken] },
  async (request) => {
    checkAppCheckToken(request, 'resendMailAliasConfirmation');
    checkAuthentication(request, 'resendMailAliasConfirmation');

    const aliasKey = request.data?.aliasKey;
    if (typeof aliasKey !== 'string' || aliasKey === '' || aliasKey.includes('/')) {
      throw new HttpsError('invalid-argument', 'aliasKey is required.');
    }

    const db = getFirestore();
    const user = (await db.collection(UserCollection).doc(request.auth?.uid ?? '').get()).data();
    if (!user) throw new HttpsError('permission-denied', 'No user document for the caller.');
    const roles = (user['roles'] ?? {}) as Record<string, boolean>;
    if (roles['admin'] !== true && roles['privileged'] !== true) {
      throw new HttpsError('permission-denied', 'Only admins and privileged users may resend confirmations.');
    }

    const alias = (await db.collection(MailAliasCollection).doc(aliasKey).get()).data();
    const callerTenants: string[] = user['tenants'] ?? [];
    const aliasTenants: string[] = alias?.['tenants'] ?? [];
    // a legitimate row has exactly one tenant; anything else is never resent for
    const tenantId = aliasTenants.length === 1 && callerTenants.includes(aliasTenants[0]) ? aliasTenants[0] : undefined;
    if (!alias || !tenantId) {
      throw new HttpsError('not-found', 'Mail alias not found.');
    }
    const providerId = String(alias['providerId'] ?? '');
    if (providerId === '') throw new HttpsError('failed-precondition', 'The alias is not set up at the mail provider yet.');
    if (Number(alias['unconfirmedCount'] ?? 0) === 0) return { resent: 0 };

    const config = (await db.collection(AppConfigCollection).doc(tenantId).get()).data();
    const mailHostingId = String(config?.['mailHostingId'] ?? '');
    if (mailHostingId === '') throw new HttpsError('failed-precondition', 'The tenant has no mail hosting.');

    try {
      const client = createInfomaniakClient(infomaniakApiToken.value());
      const redirection = (await client.listRedirections(mailHostingId)).find((x) => x.id === providerId);
      if (!redirection) throw new HttpsError('not-found', 'The redirection no longer exists at the mail provider.');
      const unconfirmed = redirection.targets.filter((t) => !t.confirmed).length;
      if (unconfirmed === 0) return { resent: 0 };
      await client.resendConfirmation(mailHostingId, providerId);
      return { resent: unconfirmed };
    } catch (e) {
      if (e instanceof InfomaniakError) throw new HttpsError('unavailable', `The mail provider could not resend (${describeError(e)}).`);
      throw e;
    }
  },
);
