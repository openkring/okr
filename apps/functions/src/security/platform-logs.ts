// The platform's own logs for the forensic report (spec 1.228 §6.3): Cloud Logging entries about the involved users,
// networks and traces, from the log bucket `_Default` (functions, Identity Platform, data access), kept for 30 days.
// Admin activity audit logs are in the bucket `_Required`, older logs in the locked archive bucket: read those by hand.
//
// - Every value of a filter comes from stored data or the caller, so it is quoted and escaped; one with a control
//   character, or that is no IP address or trace id where one is expected, is left out. It can never change the filter.
// - Never throws and never logs: a failed read gives what was read so far and the error code, never the answer's text.
import { isIP } from 'node:net';
import { googleAccessToken } from '../_shared/google-access-token';
import { safeErrorCode } from '../_shared/error-code';

export interface PlatformLogQuery {
  uids: readonly string[];
  ips: readonly string[];
  traceIds: readonly string[];
  /** ISO 8601 UTC */
  from: string;
  to: string;
  /** for all pages together */
  timeoutMs: number;
}

export interface PlatformLogs {
  /** LogEntry objects as Cloud Logging returns them */
  entries: unknown[];
  /** a limit (entries, size) or an error ended the read early */
  truncated: boolean;
  /** HTTP status or error code */
  error?: string;
}

export const MAX_LOG_ENTRIES = 5000;
/** Cloud Logging refuses filters above 20 000 characters */
export const MAX_FILTER_CHARS = 18_000;
/** characters of JSON kept in memory: an entry can have up to 256 KB */
const MAX_LOG_CHARS = 30_000_000;
const ENDPOINT = 'https://logging.googleapis.com/v2/entries:list';
const PAGE_SIZE = 1000;
const REQUEST_TIMEOUT_MS = 20_000;
const TRACE_ID = /^[0-9a-f]{16,32}$/i;

/** A string literal of the Logging query language. */
const quoted = (v: string): string => `"${v.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
const isPlain = (v: string): boolean => v.length > 0 && v.length <= 128 && !/\p{Cc}/u.test(v);

/** The filters that together cover the query, each within the length limit. Pure. */
export function platformLogFilters(project: string, q: PlatformLogQuery): string[] {
  const clauses = [
    ...q.uids.filter(isPlain).map(quoted), // a bare literal searches every field: each log names the user elsewhere
    ...q.ips.filter((ip) => isIP(ip) > 0).flatMap((ip) =>
      ['httpRequest.remoteIp', 'jsonPayload.requestMetadata.callerIp', 'protoPayload.requestMetadata.callerIp'].map((field) => `${field}=${quoted(ip)}`)),
    ...q.traceIds.filter((t) => TRACE_ID.test(t)).map((t) => `trace=${quoted(`projects/${project}/traces/${t}`)}`),
  ];
  const head = `timestamp>=${quoted(q.from)} AND timestamp<=${quoted(q.to)} AND (`;
  const filters: string[] = [];
  let current = '';
  for (const clause of clauses) {
    if (current && head.length + current.length + clause.length + 5 > MAX_FILTER_CHARS) {
      filters.push(`${head}${current})`);
      current = '';
    }
    current = current ? `${current} OR ${clause}` : clause;
  }
  if (current) filters.push(`${head}${current})`);
  return filters;
}

interface LogPage { entries?: unknown; nextPageToken?: unknown }

const keyOf = (raw: unknown): string => {
  const e = (raw ?? {}) as Record<string, unknown>;
  return JSON.stringify([e['logName'], e['timestamp'], e['insertId']]);
};

/** Newest first within each filter, at most MAX_LOG_ENTRIES. Never throws. */
export async function readPlatformLogs(q: PlatformLogQuery): Promise<PlatformLogs> {
  const entries = new Map<string, unknown>();
  const done = (truncated: boolean, error?: string): PlatformLogs => ({ entries: [...entries.values()], truncated, ...(error ? { error } : {}) });
  try {
    const project = process.env['GCLOUD_PROJECT'];
    if (!project) return done(true, 'noProject');
    const filters = platformLogFilters(project, q);
    if (!filters.length) return done(false);
    const overall = AbortSignal.timeout(q.timeoutMs);
    const token = await googleAccessToken();
    let chars = 0;
    for (const filter of filters) {
      let pageToken = '';
      do {
        const res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            resourceNames: [`projects/${project}/locations/global/buckets/_Default/views/_AllLogs`],
            filter, orderBy: 'timestamp desc', pageSize: PAGE_SIZE, ...(pageToken ? { pageToken } : {}),
          }),
          signal: AbortSignal.any([overall, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        });
        if (!res.ok) return done(true, String(res.status));
        const text = await res.text();
        chars += text.length;
        if (chars > MAX_LOG_CHARS) return done(true);
        const page = JSON.parse(text) as LogPage;
        pageToken = typeof page.nextPageToken === 'string' ? page.nextPageToken : '';
        for (const raw of Array.isArray(page.entries) ? page.entries : []) {
          const key = keyOf(raw);
          if (entries.has(key)) continue;
          if (entries.size >= MAX_LOG_ENTRIES) return done(true);
          entries.set(key, raw);
        }
        if (entries.size >= MAX_LOG_ENTRIES && (pageToken || filter !== filters[filters.length - 1])) return done(true);
      } while (pageToken);
    }
    return done(false);
  } catch (error) {
    return done(true, safeErrorCode(error));
  }
}
