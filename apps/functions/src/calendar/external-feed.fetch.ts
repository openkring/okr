/**
 * Guarded, bounded download of an external ICS feed (spec 1.240 §6.3, limits E8).
 *
 * The address comes from a user, so this is an SSRF surface:
 * - only `https://` on port 443 (`webcal://` is rewritten), no credentials in the URL;
 * - every DNS answer of the host must be a public address, and the TLS connection goes to exactly the address
 *   that were checked (`pinnedLookup`) — a second resolution by the HTTP client could otherwise be answered
 *   differently (DNS rebinding);
 * - redirects are followed by hand (max 3), each hop re-normalised and re-checked;
 * - the body is counted while streaming and the request aborted above 5 MB; one 20 s budget covers DNS,
 *   connect, all redirects and the body.
 *
 * Errors carry only a `FeedError` code: the URL may contain a private-feed token and must never reach a log
 * or an error message.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, LookupFunction } from 'node:net';
import { Readable, pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

export type FeedError = 'invalid-url' | 'blocked-address' | 'too-large' | 'timeout' | 'not-a-calendar' | 'http-error';

export class FeedFetchError extends Error {
  constructor(public readonly code: FeedError) {
    super(code);
    this.name = 'FeedFetchError';
  }
}

/**
 * A log-safe code of a thrown value: its `code` when it has one, else its class name — never the message, which may
 * hold the feed address. The one helper for the callables (`external-feed.ts`) and the sync (`external-feed.sync.ts`).
 */
export function errorCodeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' || typeof code === 'number') return String(code);
  return err instanceof Error ? err.name : 'unknown';
}

/** E8: feed at most 5 MB (decoded body bytes). */
export const MAX_FEED_BYTES = 5 * 1024 * 1024;
/** E8: one budget for the whole exchange. */
export const FETCH_TIMEOUT_MS = 20_000;
/** §6.3: at most 3 redirects. */
export const MAX_REDIRECTS = 3;

/** Generic on purpose: no user, tenant or calendar data. */
export const FEED_REQUEST_HEADERS: Readonly<Record<string, string>> = {
  'user-agent': 'Kring-Calendar-Fetcher/1.0',
  accept: 'text/calendar, */*;q=0.1',
  'accept-encoding': 'gzip, deflate, br',
};

export interface FetchDeps {
  /** All addresses the host resolves to (v4 and v6). */
  lookup(host: string): Promise<string[]>;
  /**
   * GET `url`, connecting only to one of `addresses` (all already checked; the full list so Happy Eyeballs can
   * fall back from IPv6 to IPv4) while keeping the URL's hostname for SNI and Host. Must not follow redirects
   * and must stop when `signal` aborts. The body is the decoded (decompressed) body.
   */
  request(url: string, addresses: string[], signal: AbortSignal): Promise<Response>;
}

// ---------------------------------------------------------------------------------------------------------
// URL normalisation
// ---------------------------------------------------------------------------------------------------------

/** `https://` URL without fragment; throws `invalid-url`, or `blocked-address` for a non-public literal IP host. */
export function normalizeFeedUrl(input: string): string {
  let raw = (input ?? '').trim();
  if (/^webcal:\/\//i.test(raw)) raw = 'https://' + raw.slice('webcal://'.length);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FeedFetchError('invalid-url');
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '' || url.hostname === '') {
    throw new FeedFetchError('invalid-url');
  }
  // The WHATWG parser has already turned decimal/octal/hex IPv4 forms into dotted quads.
  const literal = hostAddress(url.hostname);
  if (isIP(literal) && !isPublicAddress(literal)) throw new FeedFetchError('blocked-address');
  url.hash = '';
  return url.href;
}

/** Hostname without the brackets of an IPv6 literal. */
function hostAddress(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

// ---------------------------------------------------------------------------------------------------------
// Address classification
// ---------------------------------------------------------------------------------------------------------

/** [first octet, second octet, prefix length] of IPv4 ranges that are not reachable public unicast. */
const BLOCKED_V4: readonly (readonly [number, number, number, number, number])[] = [
  [0, 0, 0, 0, 8], // "this" network
  [10, 0, 0, 0, 8], // private
  [100, 64, 0, 0, 10], // carrier-grade NAT
  [127, 0, 0, 0, 8], // loopback
  [169, 254, 0, 0, 16], // link-local, cloud metadata
  [172, 16, 0, 0, 12], // private
  [192, 0, 0, 0, 24], // IETF protocol assignments
  [192, 0, 2, 0, 24], // TEST-NET-1
  [192, 88, 99, 0, 24], // 6to4 relay anycast
  [192, 168, 0, 0, 16], // private
  [198, 18, 0, 0, 15], // benchmarking
  [198, 51, 100, 0, 24], // TEST-NET-2
  [203, 0, 113, 0, 24], // TEST-NET-3
  [224, 0, 0, 0, 4], // multicast
  [240, 0, 0, 0, 4], // reserved, broadcast
];

function v4ToInt(b: readonly number[]): number {
  return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
}

function isPublicV4(bytes: readonly number[]): boolean {
  const ip = v4ToInt(bytes);
  return !BLOCKED_V4.some(([a, b, c, d, len]) => {
    const mask = len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
    return (ip & mask) >>> 0 === (v4ToInt([a, b, c, d]) & mask) >>> 0;
  });
}

/** 16 bytes of an IPv6 address (zone id dropped, embedded dotted IPv4 tail supported); undefined if malformed. */
function parseV6(ip: string): number[] | undefined {
  const addr = ip.split('%')[0];
  let tail: number[] = [];
  let head = addr;
  const lastColon = addr.lastIndexOf(':');
  if (addr.slice(lastColon + 1).includes('.')) {
    const v4 = addr.slice(lastColon + 1);
    if (isIP(v4) !== 4) return undefined;
    const b = v4.split('.').map(Number);
    tail = [(b[0] << 8) | b[1], (b[2] << 8) | b[3]];
    head = addr.slice(0, lastColon + 1);
    if (head.endsWith(':') && !head.endsWith('::')) head = head.slice(0, -1);
  }
  const parts = head.split('::');
  if (parts.length > 2) return undefined;
  const toGroups = (s: string): number[] => (s === '' ? [] : s.split(':').map((g) => parseInt(g, 16)));
  const left = toGroups(parts[0]);
  const right = parts.length === 2 ? toGroups(parts[1]) : [];
  const missing = 8 - left.length - right.length - tail.length;
  if (parts.length === 1 ? missing !== 0 : missing < 0) return undefined;
  const groups = [...left, ...new Array<number>(parts.length === 2 ? missing : 0).fill(0), ...right, ...tail];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return undefined;
  return groups.flatMap((g) => [g >> 8, g & 0xff]);
}

function isPublicV6(b: readonly number[]): boolean {
  const zero = (from: number, to: number): boolean => b.slice(from, to).every((x) => x === 0);
  const v4 = b.slice(12, 16);
  // IPv4-mapped ::ffff:0:0/96 and IPv4-compatible ::/96 (includes :: and ::1) — judged by the embedded v4.
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return isPublicV4(v4);
  if (zero(0, 12)) return isPublicV4(v4);
  // NAT64 well-known prefix 64:ff9b::/96 — judged by the embedded v4; local-use 64:ff9b:1::/48 blocked.
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    return zero(4, 12) ? isPublicV4(v4) : false;
  }
  // Only global unicast 2000::/3 is public; this excludes ULA fc00::/7, link-local fe80::/10, site-local,
  // multicast ff00::/8 and the discard prefix 100::/64.
  if ((b[0] & 0xe0) !== 0x20) return false;
  // 6to4 2002::/16 — judged by the embedded v4.
  if (b[0] === 0x20 && b[1] === 0x02) return isPublicV4(b.slice(2, 6));
  // 2001::/23 IETF protocol assignments (Teredo 2001::/32, ORCHID …) and documentation 2001:db8::/32.
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] < 0x02) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false;
  return true;
}

/** true only for a reachable public unicast address (IPv4 or IPv6); false for anything else, including garbage. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPublicV4(ip.split('.').map(Number));
  if (family === 6) {
    const bytes = parseV6(ip);
    return bytes !== undefined && isPublicV6(bytes);
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Default transport (node:https, connection pinned to the checked address)
// ---------------------------------------------------------------------------------------------------------

/**
 * A `lookup` for `https.request` that answers every resolution with the already-checked addresses only.
 * The `all: true` form (Node's autoSelectFamily / Happy Eyeballs) gets the whole list, so a host whose first
 * answer is IPv6 still connects over IPv4 where the egress has no IPv6 route; the single form gets the first
 * IPv4 address, else the first address.
 */
export function pinnedLookup(addresses: readonly string[]): LookupFunction {
  const entries = addresses.map((address) => ({ address, family: isIP(address) }));
  const preferred = entries.find((e) => e.family === 4) ?? entries[0];
  return ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options?.all) callback(null, entries.map((e) => ({ ...e })));
    else callback(null, preferred.address, preferred.family);
  }) as unknown as LookupFunction;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function decodedBody(res: IncomingMessage): { stream: Readable; encoded: boolean } {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : undefined;
  if (!decoder) return { stream: res, encoded: false };
  return { stream: pipeline(res, decoder, () => undefined), encoded: true };
}

function nodeRequest(url: string, addresses: string[], signal: AbortSignal): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        headers: { ...FEED_REQUEST_HEADERS },
        lookup: pinnedLookup(addresses),
        agent: false, // no pooled socket from an earlier resolution
        signal,
      },
      (res) => {
        try {
          const status = res.statusCode ?? 0;
          const headers = new Headers();
          const location = res.headers.location;
          if (location) headers.set('location', location);
          const contentType = res.headers['content-type'];
          if (contentType) headers.set('content-type', contentType);
          const { stream, encoded } = decodedBody(res);
          const contentLength = res.headers['content-length'];
          if (contentLength && !encoded) headers.set('content-length', contentLength);
          if (NULL_BODY_STATUSES.has(status) || status < 200 || status > 599) {
            res.destroy();
            resolve(new Response(null, { status: status >= 200 && status <= 599 ? status : 502, headers }));
            return;
          }
          resolve(new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers }));
        } catch (e) {
          res.destroy();
          reject(e);
        }
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function nodeLookup(host: string): Promise<string[]> {
  const answers = await dnsLookup(host, { all: true, verbatim: true });
  return answers.map((a) => a.address);
}

const DEFAULT_DEPS: FetchDeps = { lookup: nodeLookup, request: nodeRequest };

// ---------------------------------------------------------------------------------------------------------
// fetchFeed
// ---------------------------------------------------------------------------------------------------------

/** Resolves `promise`, or rejects with `timeout` as soon as `signal` aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new FeedFetchError('timeout'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new FeedFetchError('timeout'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** The addresses the connection may use; every answer must be public. */
async function resolvePublic(url: string, deps: FetchDeps, signal: AbortSignal): Promise<string[]> {
  const host = hostAddress(new URL(url).hostname);
  if (isIP(host)) return [host]; // literal, already checked by normalizeFeedUrl
  const addresses = await raceAbort(deps.lookup(host), signal);
  if (addresses.length === 0) throw new FeedFetchError('http-error');
  if (!addresses.every(isPublicAddress)) throw new FeedFetchError('blocked-address');
  return addresses;
}

function cancelBody(res: Response): void {
  res.body?.cancel().catch(() => undefined);
}

async function readBounded(res: Response, signal: AbortSignal): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) {
    cancelBody(res);
    throw new FeedFetchError('too-large');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let received = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await raceAbort(reader.read(), signal);
      if (done) break;
      received += value.byteLength;
      if (received > MAX_FEED_BYTES) throw new FeedFetchError('too-large');
      text += decoder.decode(value, { stream: true });
    }
  } catch (e) {
    reader.cancel().catch(() => undefined);
    throw e;
  }
  return text + decoder.decode();
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Downloads the ICS feed at `url` under the §6.3 guard and the E8 limits.
 * Rejects only with `FeedFetchError`; its message is the code, never the URL.
 */
export async function fetchFeed(url: string, deps: FetchDeps = DEFAULT_DEPS): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const signal = controller.signal;
  try {
    let current = normalizeFeedUrl(url);
    for (let hop = 0; ; hop++) {
      const addresses = await resolvePublic(current, deps, signal);
      const res = await raceAbort(deps.request(current, addresses, signal), signal);
      if (isRedirect(res.status)) {
        cancelBody(res);
        const location = res.headers.get('location');
        if (hop >= MAX_REDIRECTS || !location) throw new FeedFetchError('http-error');
        let next: string;
        try {
          next = new URL(location, current).href;
        } catch {
          throw new FeedFetchError('invalid-url');
        }
        current = normalizeFeedUrl(next);
        continue;
      }
      if (!res.ok) {
        cancelBody(res);
        throw new FeedFetchError('http-error');
      }
      const text = await readBounded(res, signal);
      if (!text.includes('BEGIN:VCALENDAR')) throw new FeedFetchError('not-a-calendar');
      return text;
    }
  } catch (e) {
    if (e instanceof FeedFetchError) throw e;
    // Anything else (socket error, TLS failure, abort surfacing as AbortError) — never re-throw it: its
    // message may name the host or URL.
    throw new FeedFetchError(signal.aborted ? 'timeout' : 'http-error');
  } finally {
    clearTimeout(timer);
    if (!signal.aborted) controller.abort(); // stop anything still running (e.g. a body we gave up on)
  }
}
