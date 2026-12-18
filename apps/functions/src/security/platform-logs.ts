// The platform's own logs for the forensic report (spec 1.228 §6.3), from Cloud Logging:
// - bucket `_Default` (functions, Identity Platform, data access; 30 days): entries about the involved users, networks, traces;
// - bucket `_Required` (admin activity audit logs; 400 days): changes of the infrastructure made by the involved accounts
//   or from their networks, and all changes around an incident that concerns the infrastructure.
// Older logs are in the locked archive bucket: read those by hand.
//
// - Both are named by their log view, the only form of `resourceNames` that addresses one bucket
//   (`projects/<id>/locations/<location>/buckets/<bucket>/views/<view>`, entries.list reference).
// - Each search (by user, by network, …) has its own share of the entries, bytes and time, so that one noisy subject
//   cannot use them up; what a search leaves goes to the next.
// - Every value of a filter comes from stored data or the caller, so it is quoted and escaped; one with a control
//   character, or that is no IP address or trace id where one is expected, is left out. It can never change the filter.
// - Never throws and never logs: a failed search gives what was read so far and the error code, never the answer's text.
// - Entries are kept as encoded JSON, not as objects, so a limit in bytes is also what they take in memory.
import { isIP } from 'node:net';
import { googleAccessToken } from '../_shared/google-access-token';
import { safeErrorCode } from '../_shared/error-code';
import { within } from './deadline';

export interface PlatformLogQuery {
  uids: readonly string[];
  ips: readonly string[];
  traceIds: readonly string[];
  /** ISO 8601 UTC */
  from: string;
  to: string;
  /** end of the time for all searches together, ms */
  untilMs: number;
}

export interface AdminLogQuery {
  /** login addresses of the involved accounts */
  emails: readonly string[];
  ips: readonly string[];
  from: string;
  to: string;
  /** every change in these times is read, whoever made it; ISO 8601 UTC */
  around: readonly { from: string; to: string }[];
  untilMs: number;
}

export interface LogSearch { name: string; filters: string[] }
export interface LogSearchResult {
  name: string;
  entries: number;
  /** the limit that ended the search early */
  limit?: 'count' | 'size';
  /** HTTP status or error code that ended the search early */
  error?: string;
}
export interface LogRead {
  /** LogEntry objects as Cloud Logging returns them, each as JSON in UTF-8 */
  entries: Buffer[];
  searches: LogSearchResult[];
}

export const MAX_LOG_ENTRIES = 5000;
export const MAX_ADMIN_ENTRIES = 2000;
/** Cloud Logging refuses filters above 20 000 characters */
export const MAX_FILTER_CHARS = 18_000;
/** UTF-8 bytes kept in memory: an entry can have up to 256 KB */
export const MAX_LOG_BYTES = 20_000_000;
export const MAX_ADMIN_BYTES = 6_000_000;
/** of one answer: its text and its objects are in memory until its entries are encoded */
export const MAX_PAGE_BYTES = 8_000_000;
const ENDPOINT = 'https://logging.googleapis.com/v2/entries:list';
const PAGE_SIZE = 1000;
/** after a page above MAX_PAGE_BYTES: with entries of at most 256 KB this many fit */
const SMALL_PAGE_SIZE = 20;
const REQUEST_TIMEOUT_MS = 20_000;
const TRACE_ID = /^[0-9a-f]{16,32}$/i;

/*-------------------------------- filters --------------------------------*/

/** A string literal of the Logging query language. */
const quoted = (v: string): string => `"${v.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const isPlain = (v: string): boolean => v.length > 0 && v.length <= 254 && !/\p{Cc}/u.test(v);
const isAddress = (v: string): boolean => isPlain(v) && v.includes('@');
const between = (from: string, to: string): string => `timestamp>=${quoted(from)} AND timestamp<=${quoted(to)}`;

/** `head AND (a OR b OR …)`, in as many filters as the length limit asks for. */
function anyOf(head: string, clauses: readonly string[]): string[] {
  const filters: string[] = [];
  let current = '';
  for (const clause of clauses) {
    if (current && head.length + current.length + clause.length + 11 > MAX_FILTER_CHARS) {
      filters.push(`${head} AND (${current})`);
      current = '';
    }
    current = current ? `${current} OR ${clause}` : clause;
  }
  if (current) filters.push(`${head} AND (${current})`);
  return filters;
}

/** The noisiest search is the last: it can use what the others left. Pure. */
export function platformLogSearches(project: string, q: PlatformLogQuery): LogSearch[] {
  const head = between(q.from, q.to);
  return [
    { name: 'trace', filters: anyOf(head, q.traceIds.filter((t) => TRACE_ID.test(t)).map((t) => `trace=${quoted(`projects/${project}/traces/${t}`)}`)) },
    { name: 'ip', filters: anyOf(head, q.ips.filter((ip) => isIP(ip) > 0).flatMap((ip) =>
      ['httpRequest.remoteIp', 'jsonPayload.requestMetadata.callerIp', 'protoPayload.requestMetadata.callerIp'].map((field) => `${field}=${quoted(ip)}`))) },
    { name: 'uid', filters: anyOf(head, q.uids.filter(isPlain).map(quoted)) }, // a bare literal searches every field: each log names the user elsewhere
  ].filter((s) => s.filters.length);
}

/** Pure. */
export function adminLogSearches(q: AdminLogQuery): LogSearch[] {
  const log = 'log_id("cloudaudit.googleapis.com/activity")';
  const who = [
    ...q.emails.filter(isAddress).map((e) => `protoPayload.authenticationInfo.principalEmail=${quoted(e)}`),
    ...q.ips.filter((ip) => isIP(ip) > 0).map((ip) => `protoPayload.requestMetadata.callerIp=${quoted(ip)}`),
  ];
  return [
    { name: 'incident', filters: anyOf(log, q.around.map((w) => `(${between(w.from, w.to)})`)) },
    { name: 'account', filters: anyOf(`${log} AND ${between(q.from, q.to)}`, who) },
  ].filter((s) => s.filters.length);
}

/*-------------------------------- reading --------------------------------*/

interface LogPage { entries?: unknown; nextPageToken?: unknown }

const keyOf = (raw: unknown): string => {
  const e = (raw ?? {}) as Record<string, unknown>;
  return JSON.stringify([e['logName'], e['timestamp'], e['insertId']]);
};

/** The text of the answer, or undefined when it has more than MAX_PAGE_BYTES: the rest is then not read. */
async function textOf(res: Response): Promise<string | undefined> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_PAGE_BYTES) return undefined; // leaving the loop cancels the stream
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

interface Budget { entries: number; bytes: number }
interface ReadInput { view: string; searches: readonly LogSearch[]; untilMs: number; max: Budget }

/** Reads the entries of one log view, newest first within each filter. Never throws. */
async function readView(project: string, input: ReadInput): Promise<LogRead> {
  const seen = new Set<string>();
  const entries: Buffer[] = [];
  const left: Budget = { ...input.max };
  const searches: LogSearchResult[] = [];
  let token = '';

  /** Reads one filter within `quota`; gives the limit that ended it early. */
  const readFilter = async (filter: string, quota: Budget, until: AbortSignal): Promise<LogSearchResult['limit']> => {
    const end: Budget = { entries: left.entries - quota.entries, bytes: left.bytes - quota.bytes };
    let pageSize = PAGE_SIZE;
    let pageToken = '';
    for (;;) {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resourceNames: [`projects/${project}/locations/global/buckets/${input.view}`],
          filter, orderBy: 'timestamp desc', pageSize, ...(pageToken ? { pageToken } : {}),
        }),
        signal: AbortSignal.any([until, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      if (!res.ok) throw Object.assign(new Error('entries:list'), { code: res.status });
      const text = await textOf(res);
      if (text === undefined) {
        if (pageSize === SMALL_PAGE_SIZE) return 'size';
        pageSize = SMALL_PAGE_SIZE; // from the start again: a token belongs to the page size it was made with
        pageToken = '';
        continue;
      }
      const page = JSON.parse(text) as LogPage;
      pageToken = typeof page.nextPageToken === 'string' ? page.nextPageToken : '';
      for (const raw of Array.isArray(page.entries) ? page.entries : []) {
        const key = keyOf(raw);
        if (seen.has(key)) continue;
        if (left.entries <= end.entries) return 'count';
        const data = Buffer.from(JSON.stringify(raw));
        if (left.bytes - data.length < end.bytes) return 'size';
        seen.add(key);
        entries.push(data);
        left.entries--;
        left.bytes -= data.length;
      }
      if (pageToken && left.entries <= end.entries) return 'count';
      if (!pageToken) return undefined;
    }
  };

  for (const [i, search] of input.searches.entries()) {
    const before = entries.length;
    const result: LogSearchResult = { name: search.name, entries: 0 };
    const open = input.searches.length - i;
    const share: Budget = { entries: Math.floor(left.entries / open), bytes: Math.floor(left.bytes / open) };
    const endOf = { entries: left.entries - share.entries, bytes: left.bytes - share.bytes };
    const untilMs = Date.now() + (input.untilMs - Date.now()) / open;
    try {
      token ||= await within(untilMs, googleAccessToken);
      const until = AbortSignal.timeout(Math.max(1, Math.floor(untilMs - Date.now())));
      for (const [k, filter] of search.filters.entries()) {
        const rest = search.filters.length - k;
        const limit = await readFilter(filter, {
          entries: Math.floor((left.entries - endOf.entries) / rest), bytes: Math.floor((left.bytes - endOf.bytes) / rest),
        }, until);
        result.limit ??= limit;
      }
    } catch (error) {
      result.error = safeErrorCode(error);
    }
    result.entries = entries.length - before;
    if (result.limit === undefined) delete result.limit;
    searches.push(result);
  }
  return { entries, searches };
}

async function read(searchesOf: (project: string) => LogSearch[], view: string, untilMs: number, max: Budget): Promise<LogRead> {
  const project = process.env['GCLOUD_PROJECT'];
  if (!project) return { entries: [], searches: [{ name: 'all', entries: 0, error: 'noProject' }] };
  return readView(project, { view, searches: searchesOf(project), untilMs, max });
}

/** Entries of the bucket `_Default` about the users, networks and traces. Never throws. */
export const readPlatformLogs = (q: PlatformLogQuery): Promise<LogRead> =>
  read((project) => platformLogSearches(project, q), '_Default/views/_AllLogs', q.untilMs, { entries: MAX_LOG_ENTRIES, bytes: MAX_LOG_BYTES });

/** Admin activity audit logs of the bucket `_Required`. Never throws. */
export const readAdminLogs = (q: AdminLogQuery): Promise<LogRead> =>
  read(() => adminLogSearches(q), '_Required/views/_AllLogs', q.untilMs, { entries: MAX_ADMIN_ENTRIES, bytes: MAX_ADMIN_BYTES });
