// SSRF-guarded fetch for probing URLs taken from tenant-authored content (spec 1.223): http(s) only, no private /
// loopback / link-local targets, redirects followed by hand and re-validated on every hop.
import { type LookupAddress } from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

export type FetchLike = (
  url: string,
  init?: { method?: string; redirect?: 'manual' | 'follow'; signal?: AbortSignal },
) => Promise<{
  status: number;
  headers: { get(n: string): string | null };
  text(): Promise<string>;
  body?: { cancel(): Promise<void> } | null;
}>;

export interface GuardedFetchOptions {
  /** Host (`a.ch`, `a.ch:8080`; `www.` twin counts as the same): a redirect to any other host ends the probe with that 3xx status. */
  sameHostAs?: string;
  maxRedirects?: number;
  lookup?: (host: string) => Promise<string[]>;
  fetchImpl?: FetchLike;
  /** Read the response text of the final response (GET only); otherwise the body is cancelled. */
  wantBody?: boolean;
}

export interface GuardedFetchResult {
  status: number;
  finalUrl: string;
  /** Content-Type header of the final response, if any. */
  contentType?: string;
  body?: string;
}

const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal']);

function ipv4Blocked(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** True for an address that must not be probed (IPv4 or IPv6, incl. IPv4-mapped IPv6). */
export function isBlockedAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const kind = isIP(ip);
  if (kind === 4) return ipv4Blocked(ip);
  if (kind !== 6) return true;
  const h = expandIpv6(ip);
  const embedded = () => ipv4Blocked(`${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`);
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) return embedded(); // IPv4-mapped
  if (h.slice(0, 6).every((x) => x === 0)) return h[6] === 0 && h[7] <= 1 ? true : embedded(); // ::, ::1, IPv4-compatible
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return true; // NAT64
  if (h[0] === 0x2002) return true; // 6to4
  return (h[0] & 0xff00) === 0xff00 || (h[0] & 0xfe00) === 0xfc00 || (h[0] & 0xffc0) === 0xfe80; // multicast, ULA, link-local
}

/** Eight 16-bit groups of a valid IPv6 literal (dotted IPv4 tail and `::` expanded). */
function expandIpv6(ip: string): number[] {
  let text = ip;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [, a, b, c, d] = dotted.map(Number);
    text = text.slice(0, dotted.index) + ((a << 8) | b).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const [head, tail] = text.split('::');
  const headParts = head === '' ? [] : head.split(':');
  const tailParts = tail === undefined || tail === '' ? [] : tail.split(':');
  const fill = tail === undefined ? 0 : 8 - headParts.length - tailParts.length;
  return [...headParts, ...Array<string>(fill).fill('0'), ...tailParts].map((x) => parseInt(x, 16));
}

/** Same host, case-insensitive, with the apex and its `www.` twin counted as one (both directions). */
function sameSite(a: string, b: string): boolean {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
  return bare(a) === bare(b);
}

type LookupCallback = (err: Error | null, address?: string | LookupAddress[], family?: number) => void;
type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

/**
 * A socket `lookup` that refuses blocked addresses. It runs on the exact addresses the socket then connects to,
 * which closes the DNS-rebinding gap between the pre-check and the connect.
 */
export function createGuardedLookup(resolve: Resolver = (h) => dnsLookup(h, { all: true })) {
  return (host: string, options: { all?: boolean } | number | undefined, callback: LookupCallback): void => {
    const all = typeof options === 'object' && options !== null && options.all === true;
    resolve(host).then(
      (addresses) => {
        if (addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address))) return callback(new Error('blocked-target'));
        if (all) return callback(null, addresses);
        return callback(null, addresses[0].address, addresses[0].family);
      },
      (err: Error) => callback(err),
    );
  };
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** The default fetch: node http(s) with the guarded lookup; never follows redirects. */
export const nodeFetch: FetchLike = (url, init) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const impl = target.protocol === 'https:' ? https : http;
    const req = impl.request(
      target,
      { method: init?.method ?? 'GET', lookup: createGuardedLookup() as never, signal: init?.signal },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: { get: (n) => { const v = res.headers[n.toLowerCase()]; return Array.isArray(v) ? (v[0] ?? null) : (v ?? null); } },
          text: () =>
            new Promise<string>((ok, fail) => {
              const chunks: Buffer[] = [];
              let size = 0;
              res.on('data', (c: Buffer) => {
                size += c.length;
                if (size > MAX_BODY_BYTES) { res.destroy(); return ok(Buffer.concat(chunks).toString('utf-8')); }
                chunks.push(c);
              });
              res.on('end', () => ok(Buffer.concat(chunks).toString('utf-8')));
              res.on('error', fail);
            }),
          body: { cancel: async () => { res.destroy(); } },
        });
      },
    );
    req.on('error', reject);
    req.end();
  });

async function defaultLookup(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true })).map((a) => a.address);
}

/** Rejects with the signal's reason as soon as it aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

async function assertAllowed(url: URL, lookup: (host: string) => Promise<string[]>, signal: AbortSignal): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('blocked-target');
  const host = url.hostname.toLowerCase();
  if (host === '' || BLOCKED_HOSTS.has(host) || host.endsWith('.localhost') || host.startsWith('[') || isIP(host) !== 0) {
    throw new Error('blocked-target');
  }
  const addresses = await abortable(lookup(host), signal);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) throw new Error('blocked-target');
}

/** Never pass the global `fetch` as `fetchImpl` (it bypasses the address guard); omit it so `nodeFetch` runs. Fetches `url` (HEAD or GET) and returns the status of the final response. Throws Error('blocked-target') on refusal. */
export async function guardedFetch(
  url: string,
  init: { method: 'HEAD' | 'GET'; timeoutMs: number; signal?: AbortSignal },
  opts: GuardedFetchOptions = {},
): Promise<GuardedFetchResult> {
  const lookup = opts.lookup ?? defaultLookup;
  const fetchImpl = opts.fetchImpl ?? nodeFetch;
  const maxRedirects = opts.maxRedirects ?? 5;
  // One budget for the whole call (all redirect hops, DNS included), plus the caller's signal.
  const own = AbortSignal.timeout(init.timeoutMs);
  const signal = init.signal ? AbortSignal.any([own, init.signal]) : own;
  let current = url;
  for (let hop = 0; ; hop++) {
    const target = new URL(current);
    await assertAllowed(target, lookup, signal);
    const res = await fetchImpl(current, { method: init.method, redirect: 'manual', signal });
    const contentType = res.headers.get('content-type') ?? undefined;
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (location === null) {
      if (opts.wantBody && init.method === 'GET') return { status: res.status, finalUrl: current, contentType, body: await abortable(res.text(), signal) };
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status, finalUrl: current, contentType };
    }
    await res.body?.cancel().catch(() => undefined);
    const next = new URL(location, target);
    if (opts.sameHostAs !== undefined && !sameSite(next.host, opts.sameHostAs)) return { status: res.status, finalUrl: current };
    if (hop >= maxRedirects) throw new Error('too-many-redirects');
    current = next.href;
  }
}
