// apps/functions/src/calendar/google-sync/oauth.ts
//
// The Google OAuth callback of the calendar sync (HTTPS `calendarSyncOauth`, spec 1.244), after the
// pattern of external-doc-oauth.ts: signed state → code exchange → sealed PENDING grant → 302 back into the
// app with the grant code in the fragment. It activates nothing; `calendarSync.connectFinish` does, and only
// for the signed-in user who started the flow. Never logged: Google's code, state, tokens, the grant code.

import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { ProviderTokenCollection } from '@okr/shared-models';

import * as gdrive from '../../external-doc/gdrive-client';
import { realImportDeps, type CallerUser } from '../../external-doc/import-snapshot';
import { newGrantCode, PENDING_GRANT_TTL_MS, pendingGrantId, type PendingGrantDoc } from '../../external-doc/pending-grant';
import { verifyState } from '../../external-doc/signing';
import { sealToken } from '../../external-doc/token-crypto';
import { CALENDAR_SCOPE } from './gcal-client';
import { otherGrantInUse, revokeUnlessShared } from './grant-use';
import { CALSYNC_SECRETS, calsyncSigningKey, calsyncTokenKey } from './secrets';
import { tokenKeyOf } from './store';

export const CALSYNC_OAUTH_FUNCTION_NAME = 'calendarSyncOauth';
/** The page the callback returns to, relative to the return origin. */
export const CALSYNC_RETURN_PATH = '/calevent/my/c-calevents';

const FAILED_PAGE = 'Die Verbindung mit Google hat nicht geklappt. Bitte schliesse dieses Fenster und versuche es in der App noch einmal.';

/** Its own prefix: `externalDoc` can never consume a calendar grant, nor the other way round. */
export const calsyncGrantId = (code: string): string => pendingGrantId(`calsync:${code}`);

/** The callback's own public URL: a redirect URI registered with Google. */
export function calsyncRedirectUri(projectId: string | undefined = process.env['GCLOUD_PROJECT']): string {
  if (!projectId) throw new Error('calendar sync: no project id for the OAuth redirect URI');
  return `https://europe-west6-${projectId}.cloudfunctions.net/${CALSYNC_OAUTH_FUNCTION_NAME}`;
}

export interface CalsyncSecretValues {
  clientId: string;
  clientSecret: string;
  tokenKey: string;
  signingKey: string;
}

export const calsyncSecretValues = (): CalsyncSecretValues => {
  const { clientId, clientSecret } = realImportDeps.secrets();
  return { clientId, clientSecret, tokenKey: calsyncTokenKey.value(), signingKey: calsyncSigningKey.value() };
};

export interface CalsyncOAuthDeps {
  now(): number;
  secrets(): CalsyncSecretValues;
  redirectUri(): string;
  exchangeCode(code: string, redirectUri: string, clientId: string, clientSecret: string): ReturnType<typeof gdrive.exchangeCode>;
  revokeToken(token: string): Promise<void>;
  otherGrantInUse(email: string, ownPath: string): Promise<boolean>;
  readUser(uid: string): Promise<CallerUser | undefined>;
  newGrantCode(): string;
  savePendingGrant(id: string, grant: PendingGrantDoc): Promise<void>;
}

export type CalsyncOAuthOutcome = { status: 302; location: string } | { status: 400; body: string };

export async function handleCalsyncCallback(query: Record<string, string>, deps: CalsyncOAuthDeps): Promise<CalsyncOAuthOutcome> {
  const nowMs = deps.now();
  const secrets = deps.secrets();
  const state = verifyState(query['state'] ?? '', secrets.signingKey, nowMs);
  if (!state) {
    logger.warn('calendarSyncOauth: invalid or expired state');
    return { status: 400, body: FAILED_PAGE };
  }
  const page = `${state.returnOrigin}${CALSYNC_RETURN_PATH}`;
  const back = (grantCode?: string): CalsyncOAuthOutcome => ({
    status: 302,
    // the grant code goes in the fragment: it never reaches a server, a Referer or a logged request URL
    location: grantCode ? `${page}?calsync=1#grant=${encodeURIComponent(grantCode)}` : `${page}?calsync=0`,
  });

  const code = query['code'] ?? '';
  if (query['error'] || !code) {
    logger.info('calendarSyncOauth: consent not given', { uid: state.uid });
    return back();
  }
  try {
    const user = await deps.readUser(state.uid);
    if (!user || user.tenants[0] !== state.tenantId || !user.personKey) {
      logger.warn('calendarSyncOauth: user does not match the state', { uid: state.uid });
      return back();
    }
    const grant = await deps.exchangeCode(code, deps.redirectUri(), secrets.clientId, secrets.clientSecret);
    if (!grant.scopes.includes(CALENDAR_SCOPE)) {
      // the member unticked the calendar permission: no half connection. No path is excluded — an
      // earlier sync of the member with this account would be cut off by the revoke too
      await revokeUnlessShared(grant.refreshToken, grant.email, '', deps);
      logger.info('calendarSyncOauth: calendar access not granted', { uid: state.uid });
      return back();
    }
    const syncId = `${state.uid}_${state.tenantId}`;
    const grantCode = deps.newGrantCode();
    await deps.savePendingGrant(calsyncGrantId(grantCode), {
      // sealed as the push engine reads it, so connectFinish stores it as it is
      sealed: sealToken(grant.refreshToken, secrets.tokenKey, tokenKeyOf(syncId)),
      connectionKey: syncId,
      uid: state.uid,
      tenantId: state.tenantId,
      email: grant.email,
      scopes: grant.scopes,
      expiresAt: nowMs + PENDING_GRANT_TTL_MS,
    });
    logger.info('calendarSyncOauth: grant pending', { uid: state.uid });
    return back(grantCode);
  } catch (err) {
    logger.error('calendarSyncOauth: failed', { uid: state.uid, error: err instanceof Error ? err.name : 'unknown', detail: err instanceof Error ? err.message : '' });
    return back();
  }
}

// ---------------------------------------------------------------------------------------------
// Real wiring.

export const realCalsyncOAuthDeps: CalsyncOAuthDeps = {
  now: () => Date.now(),
  secrets: calsyncSecretValues,
  redirectUri: () => calsyncRedirectUri(),
  exchangeCode: (code, redirectUri, clientId, clientSecret) => gdrive.exchangeCode(code, redirectUri, clientId, clientSecret),
  revokeToken: token => gdrive.revokeToken(token),
  otherGrantInUse,
  readUser: uid => realImportDeps.readUser(uid),
  newGrantCode,
  savePendingGrant: async (id, grant) => { await getFirestore().collection(ProviderTokenCollection).doc(id).set(grant); },
};

export const calendarSyncOauth = onRequest({ region: 'europe-west6', secrets: CALSYNC_SECRETS }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') {
    res.status(405).send('Method Not Allowed');
    return;
  }
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.query)) if (typeof v === 'string') query[k] = v;
  const out = await handleCalsyncCallback(query, realCalsyncOAuthDeps);
  if (out.status === 302) res.redirect(302, out.location);
  else res.status(400).type('text/plain; charset=utf-8').send(out.body);
});
