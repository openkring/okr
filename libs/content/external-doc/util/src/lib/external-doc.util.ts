import type { ExternalDocModel, ProviderConnectionModel } from '@okr/shared-models';

/** How a linked Google document reads in the list. */
export type ExternalDocState = 'ok' | 'pending' | 'error' | 'gone' | 'reconnect';

/**
 * The state of a linked document. Order of precedence: a connection that is not active (expired, revoked,
 * missing) wins over everything, since nothing can be imported until the user connects again; then a file
 * trashed or deleted in Google; then a failed import; then a change that waits for its import.
 */
export function externalDocState(ref: ExternalDocModel, conn: ProviderConnectionModel | undefined): ExternalDocState {
  if (!conn || conn.status !== 'active') return 'reconnect';
  if (ref.upstreamGone) return 'gone';
  if (ref.lastError) return 'error';
  if (ref.pendingChangeAt || !ref.latestDocumentKey || ref.importedVersion !== ref.upstreamVersion) return 'pending';
  return 'ok';
}

const STATUS_RANK: Record<string, number> = { active: 2, expired: 1 };

/**
 * The connection the page shows: an active one before an expired one (so the user is offered to reconnect),
 * the most recently connected among equals. Revoked and archived connections are history.
 */
export function activeConnectionOf(connections: ProviderConnectionModel[]): ProviderConnectionModel | undefined {
  return connections
    .filter((c) => !c.isArchived && (STATUS_RANK[c.status] ?? 0) > 0)
    .sort((a, b) => (STATUS_RANK[b.status] - STATUS_RANK[a.status]) || (b.connectedAt ?? '').localeCompare(a.connectedAt ?? ''))[0];
}

/** What the OAuth callback left in the url: nothing, a grant to activate, or a failed attempt. */
export type ConnectReturn = { kind: 'none' } | { kind: 'grant'; grant: string } | { kind: 'failed' };

/** Same shape the server accepts (pending-grant.ts `isGrantCode`): 32 random bytes, base64url. */
const GRANT_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Reads the return of the Google consent: `?connected=1#grant=<code>` or `?connected=0`.
 * The grant lives in the fragment so it never reaches a server log; it is still in the url, so the caller
 * clears both hash and query right after reading.
 */
export function readConnectReturn(search: string, hash: string): ConnectReturn {
  const connected = new URLSearchParams(search).get('connected');
  let grant = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get('grant') ?? '';
  try {
    grant = decodeURIComponent(grant);
  } catch {
    grant = '';
  }
  if (GRANT_RE.test(grant)) return { kind: 'grant', grant };
  if (connected !== null || grant !== '') return { kind: 'failed' };
  return { kind: 'none' };
}

const SERVER_ERROR_PREFIX = '@content.externalDoc.error.';
export const EXTDOC_FAILED_KEY = SERVER_ERROR_PREFIX + 'failed';

/** The i18n key to show for a failed callable: the server's own key (HttpsError message), else the generic one. */
export function externalDocErrorKey(err: unknown): string {
  const message = (err as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' && message.startsWith(SERVER_ERROR_PREFIX) ? message : EXTDOC_FAILED_KEY;
}

/** Browser key and Cloud project number for the Google Picker. Both are public by design. */
export interface PickerConfig {
  apiKey: string;
  appId: string;
}

const nonEmpty = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * The Picker's key and app id. Read from the app config document (`googlePickerApiKey`, `googlePickerAppId`,
 * set at the Google Cloud setup, plan Task 0 Step 5); without them the Firebase web key and the project number
 * (`messagingSenderId` is the project number) stand in, which works once the Picker API is allowed for that key.
 */
export function pickerConfigOf(
  appConfig: Record<string, unknown> | undefined,
  firebase: { apiKey: string; messagingSenderId: string },
): PickerConfig | undefined {
  const apiKey = nonEmpty(appConfig?.['googlePickerApiKey']) || nonEmpty(firebase.apiKey);
  const appId = nonEmpty(appConfig?.['googlePickerAppId']) || nonEmpty(firebase.messagingSenderId);
  return apiKey && appId ? { apiKey, appId } : undefined;
}
