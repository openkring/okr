// The Google OAuth callback of the external office integration (HTTPS `externalDocOauth`).
// state (HMAC, 10 min, signing.ts) → code exchange → refresh token sealed with EXTDOC_TOKEN_KEY (aad = the future
// connection okey) into a PENDING grant (pending-grant.ts) → 302 back into the app with `?connected=1#grant=<code>`.
// The callback cannot know who is in the browser (a consent link can be forwarded), so it activates nothing:
// the `connectFinish` op does, and only for the signed-in user who started the flow (state uid).
// A forged or expired state gets a plain page (its returnOrigin cannot be trusted); every other failure a 302 to
// `?connected=0`. Never logged, never echoed: Google's code, state, tokens, the grant code.
import { createHash } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { ProviderTokenCollection } from '@okr/shared-models';
import { otherGrantInUse, revokeUnlessShared } from '../calendar/google-sync/grant-use';
import * as gdrive from './gdrive-client';
import { realImportDeps, type CallerUser, type ExtDocSecrets } from './import-snapshot';
import { newGrantCode, PENDING_GRANT_TTL_MS, pendingGrantId, type PendingGrantDoc } from './pending-grant';
import { EXTDOC_SECRETS } from './secrets';
import { verifyState } from './signing';
import { sealToken } from './token-crypto';

export const OAUTH_FUNCTION_NAME = 'externalDocOauth';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** The page the callback returns to, relative to the return origin. */
export const EXTERNAL_DOCS_PATH = '/private/external-docs';

const FAILED_PAGE = 'Die Verbindung mit Google hat nicht geklappt. Bitte schliesse dieses Fenster und versuche es in der App noch einmal.';

/** The callback's own public URL: the OAuth redirect URI registered with Google. */
export function oauthRedirectUri(projectId: string | undefined = process.env['GCLOUD_PROJECT']): string {
  if (!projectId) throw new Error('external-doc: no project id for the OAuth redirect URI');
  return `https://europe-west6-${projectId}.cloudfunctions.net/${OAUTH_FUNCTION_NAME}`;
}

/** One connection per person, tenant and Google account: reconnecting revives the same connection and its links. */
export function connectionKeyOf(tenantId: string, uid: string, accountEmail: string): string {
  const h = createHash('sha256').update(`gdrive\0${tenantId}\0${uid}\0${accountEmail.toLowerCase()}`).digest('hex');
  return `gdrive-${h.slice(0, 32)}`;
}

export interface OAuthDeps {
  now(): number;
  secrets(): ExtDocSecrets;
  redirectUri(): string;
  exchangeCode(code: string, redirectUri: string, clientId: string, clientSecret: string): ReturnType<typeof gdrive.exchangeCode>;
  revokeToken(token: string): Promise<void>;
  otherGrantInUse(email: string, ownPath: string): Promise<boolean>;
  readUser(uid: string): Promise<CallerUser | undefined>;
  newGrantCode(): string;
  savePendingGrant(id: string, grant: PendingGrantDoc): Promise<void>;
}

export type OAuthOutcome = { status: 302; location: string } | { status: 400; body: string };

export async function handleOAuthCallback(query: Record<string, string>, deps: OAuthDeps): Promise<OAuthOutcome> {
  const nowMs = deps.now();
  const secrets = deps.secrets();
  const state = verifyState(query['state'] ?? '', secrets.signingKey, nowMs);
  if (!state) {
    logger.warn('externalDocOauth: invalid or expired state');
    return { status: 400, body: FAILED_PAGE };
  }
  const page = `${state.returnOrigin}${EXTERNAL_DOCS_PATH}`;
  const back = (grantCode?: string): OAuthOutcome => ({
    status: 302,
    // the grant code goes in the fragment: it never reaches a server, a Referer or a logged request URL
    location: grantCode ? `${page}?connected=1#grant=${encodeURIComponent(grantCode)}` : `${page}?connected=0`,
  });

  const code = query['code'] ?? '';
  if (query['error'] || !code) {
    logger.info('externalDocOauth: consent not given', { uid: state.uid });
    return back();
  }
  try {
    const user = await deps.readUser(state.uid);
    if (!user || user.tenants[0] !== state.tenantId || !user.personKey) {
      logger.warn('externalDocOauth: user does not match the state', { uid: state.uid });
      return back();
    }
    const grant = await deps.exchangeCode(code, deps.redirectUri(), secrets.clientId, secrets.clientSecret);
    if (!grant.scopes.includes(DRIVE_FILE_SCOPE)) {
      // the user unticked Drive access on Google's consent screen: the grant is useless, give it back
      // unless a connection or calendar sync of the same account would be cut off with it
      await revokeUnlessShared(grant.refreshToken, grant.email, '', deps);
      logger.info('externalDocOauth: Drive access not granted', { uid: state.uid });
      return back();
    }
    const connectionKey = connectionKeyOf(state.tenantId, state.uid, grant.email);
    const grantCode = deps.newGrantCode();
    await deps.savePendingGrant(pendingGrantId(grantCode), {
      sealed: sealToken(grant.refreshToken, secrets.tokenKey, connectionKey),
      connectionKey,
      uid: state.uid,
      tenantId: state.tenantId,
      email: grant.email,
      scopes: grant.scopes,
      expiresAt: nowMs + PENDING_GRANT_TTL_MS,
    });
    logger.info('externalDocOauth: grant pending', { uid: state.uid, connectionKey });
    return back(grantCode);
  } catch (err) {
    logger.error('externalDocOauth: failed', { uid: state.uid, error: err instanceof Error ? err.name : 'unknown', detail: err instanceof Error ? err.message : '' });
    return back();
  }
}

// ---------------------------------------------------------------------------------------------
// Real wiring.

export const realOAuthDeps: OAuthDeps = {
  now: () => Date.now(),
  secrets: () => realImportDeps.secrets(),
  redirectUri: () => oauthRedirectUri(),
  exchangeCode: (code, redirectUri, clientId, clientSecret) => gdrive.exchangeCode(code, redirectUri, clientId, clientSecret),
  revokeToken: (token) => gdrive.revokeToken(token),
  otherGrantInUse,
  readUser: (uid) => realImportDeps.readUser(uid),
  newGrantCode,
  savePendingGrant: async (id, grant) => { await getFirestore().collection(ProviderTokenCollection).doc(id).set(grant); },
};

export const externalDocOauth = onRequest({ region: 'europe-west6', secrets: EXTDOC_SECRETS }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') {
    res.status(405).send('Method Not Allowed');
    return;
  }
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.query)) if (typeof v === 'string') query[k] = v;
  const out = await handleOAuthCallback(query, realOAuthDeps);
  if (out.status === 302) res.redirect(302, out.location);
  else res.status(400).type('text/plain; charset=utf-8').send(out.body);
});
