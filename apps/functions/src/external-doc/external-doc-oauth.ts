// The Google OAuth callback of the external office integration (HTTPS `externalDocOauth`).
// state (HMAC, 10 min, signing.ts) → code exchange → refresh token sealed with EXTDOC_TOKEN_KEY (aad = connection
// okey) into provider-tokens → ProviderConnectionModel (no secret on it) → 302 back into the app.
// A forged or expired state gets a plain page (its returnOrigin cannot be trusted); every other failure a 302 to
// `?connected=0`. Never logged, never echoed: code, state, tokens.
import { createHash } from 'node:crypto';
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import {
  ProviderConnectionCollection, ProviderConnectionModel, ProviderTokenCollection, UserCollection, type ProviderTokenDoc,
} from '@okr/shared-models';
import { zurichStoreDateTime } from '@okr/shared-util-core';
import * as gdrive from './gdrive-client';
import { realImportDeps, type ExtDocSecrets } from './import-snapshot';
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

export interface CallerUser {
  tenants: string[];
  personKey: string;
}

/** users/{uid}: tenants and personKey only (never request data). */
export async function readCallerUser(uid: string): Promise<CallerUser | undefined> {
  const d = (await getFirestore().collection(UserCollection).doc(uid).get()).data();
  if (!d) return undefined;
  const tenants = Array.isArray(d['tenants']) ? (d['tenants'] as unknown[]).filter((t): t is string => typeof t === 'string') : [];
  return { tenants, personKey: typeof d['personKey'] === 'string' ? d['personKey'] : '' };
}

export interface OAuthDeps {
  now(): number;
  secrets(): ExtDocSecrets;
  redirectUri(): string;
  exchangeCode(code: string, redirectUri: string, clientId: string, clientSecret: string): ReturnType<typeof gdrive.exchangeCode>;
  revokeToken(token: string): Promise<void>;
  readUser(uid: string): Promise<CallerUser | undefined>;
  /** Writes the sealed token first, then the connection: an active connection always has its token. */
  saveConnection(conn: ProviderConnectionModel, sealed: string): Promise<void>;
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
  const back = (ok: boolean): OAuthOutcome => ({ status: 302, location: `${state.returnOrigin}${EXTERNAL_DOCS_PATH}?connected=${ok ? 1 : 0}` });

  const code = query['code'] ?? '';
  if (query['error'] || !code) {
    logger.info('externalDocOauth: consent not given', { uid: state.uid });
    return back(false);
  }
  try {
    const user = await deps.readUser(state.uid);
    if (!user || user.tenants[0] !== state.tenantId || !user.personKey) {
      logger.warn('externalDocOauth: user does not match the state', { uid: state.uid });
      return back(false);
    }
    const grant = await deps.exchangeCode(code, deps.redirectUri(), secrets.clientId, secrets.clientSecret);
    if (!grant.scopes.includes(DRIVE_FILE_SCOPE)) {
      // the user unticked Drive access on Google's consent screen: the grant is useless, give it back
      await deps.revokeToken(grant.refreshToken).catch(() => undefined);
      logger.info('externalDocOauth: Drive access not granted', { uid: state.uid });
      return back(false);
    }
    const conn = new ProviderConnectionModel(state.tenantId);
    conn.okey = connectionKeyOf(state.tenantId, state.uid, grant.email);
    conn.ownerPersonKey = user.personKey;
    conn.ownerUid = state.uid;
    conn.accountEmail = grant.email;
    conn.scopes = grant.scopes;
    conn.status = 'active';
    conn.connectedAt = zurichStoreDateTime(new Date(nowMs));
    conn.lastError = '';
    await deps.saveConnection(conn, sealToken(grant.refreshToken, secrets.tokenKey, conn.okey));
    logger.info('externalDocOauth: connected', { uid: state.uid, connectionKey: conn.okey });
    return back(true);
  } catch (err) {
    logger.error('externalDocOauth: failed', { uid: state.uid, error: err instanceof Error ? err.name : 'unknown' });
    return back(false);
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
  readUser: readCallerUser,
  saveConnection: async (conn, sealed) => {
    const db = getFirestore();
    const tokenDoc: ProviderTokenDoc = { sealed };
    await db.collection(ProviderTokenCollection).doc(conn.okey).set(tokenDoc);
    const { okey, ...data } = conn;
    await db.collection(ProviderConnectionCollection).doc(okey).set({ ...data });
  },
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
