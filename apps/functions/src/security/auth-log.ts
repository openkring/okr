// Reads Identity Platform's sign-in log (Cloud Logging) for the security sweep (spec 1.228).
// Only SignInWithPassword entries; custom-token sign-ins carry no uid and are not read.
// Never logs an email, uid, IP or the token; an error carries the HTTP status (also as `code`), not the body.

import { googleAccessToken } from '../_shared/google-access-token';

export interface AuthLogEntry {
  /** insertId */
  id: string;
  /** ISO 8601 UTC, ms precision */
  at: string;
  /** lower case */
  email: string;
  /** response.localId, '' on failure */
  uid: string;
  ip: string;
  userAgent: string;
  outcome: 'ok' | 'failed' | 'other';
  /**
   * request.returnSecureToken !== true, as our own server sends it (loginWithLoginId). The caller sets that
   * flag, so it is only a claim: trust it together with the network the entry came from (isFromOurServer).
   */
  proxied: boolean;
}

const FAILURES = new Set(['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'USER_DISABLED', 'TOO_MANY_ATTEMPTS_TRY_LATER']);
const ENDPOINT = 'https://logging.googleapis.com/v2/entries:list';
const PAGE_SIZE = 1000;
const MAX_PAGES = 5;
const TIMEOUT_MS = 10_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A success carries an empty status (`status: {}`), a failure a code and usually a message. */
function outcomeOf(status: unknown): AuthLogEntry['outcome'] {
  if (!isRecord(status)) return 'ok';
  const message = str(status['message']);
  if (!message && !status['code']) return 'ok';
  return FAILURES.has(message.split(/[\s:]/)[0] ?? '') ? 'failed' : 'other';
}

/** Pure: one log entry; undefined when it is another method or lacks insertId, timestamp or email. */
export function parseAuthLogEntry(raw: unknown): AuthLogEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const payload = raw['jsonPayload'];
  if (!isRecord(payload)) return undefined;
  if (!str(payload['methodName']).endsWith('.SignInWithPassword')) return undefined;
  const id = str(raw['insertId']);
  if (!id) return undefined;
  const ms = typeof raw['timestamp'] === 'string' ? Date.parse(raw['timestamp']) : NaN;
  if (Number.isNaN(ms)) return undefined;
  const request = isRecord(payload['request']) ? payload['request'] : {};
  const email = str(request['email']).trim().toLowerCase();
  if (!email) return undefined;
  const meta = isRecord(payload['requestMetadata']) ? payload['requestMetadata'] : {};
  const response = isRecord(payload['response']) ? payload['response'] : {};
  const outcome = outcomeOf(payload['status']);
  return {
    id,
    at: new Date(ms).toISOString(),
    email,
    uid: outcome === 'ok' ? str(response['localId']) : '',
    ip: str(meta['callerIp']),
    userAgent: str(meta['callerSuppliedUserAgent']),
    outcome,
    proxied: request['returnSecureToken'] !== true,
  };
}

/**
 * Password sign-ins since `since`, newest first; truncated when more pages remained after 5.
 * `successesOnly` reads just those with a uid, so that a flood of failures cannot push them out of the 5 pages.
 */
export async function readPasswordSignIns(since: Date, { successesOnly = false } = {}): Promise<{ entries: AuthLogEntry[]; truncated: boolean }> {
  const project = process.env['GCLOUD_PROJECT'];
  if (!project) throw new Error('auth-log: GCLOUD_PROJECT is not set');
  const filter =
    `logName="projects/${project}/logs/identitytoolkit.googleapis.com%2Frequests"\n` +
    `AND jsonPayload.methodName:"SignInWithPassword" AND timestamp>="${since.toISOString()}"` +
    (successesOnly ? ' AND jsonPayload.response.localId:*' : '');
  const token = await googleAccessToken();
  const entries: AuthLogEntry[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceNames: [`projects/${project}`], filter, orderBy: 'timestamp desc', pageSize: PAGE_SIZE, ...(pageToken ? { pageToken } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw Object.assign(new Error(`auth-log: Cloud Logging answered ${res.status}`), { code: res.status });
    const body = (await res.json()) as { entries?: unknown; nextPageToken?: unknown };
    for (const raw of Array.isArray(body.entries) ? body.entries : []) {
      const entry = parseAuthLogEntry(raw);
      if (entry) entries.push(entry);
    }
    pageToken = typeof body.nextPageToken === 'string' && body.nextPageToken ? body.nextPageToken : undefined;
    if (!pageToken) return { entries, truncated: false };
  }
  return { entries, truncated: true };
}
