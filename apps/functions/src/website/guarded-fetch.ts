// SSRF-guarded fetch for probing URLs taken from tenant-authored content (spec 1.223): http(s) only, no private /
// loopback / link-local targets, redirects followed by hand and re-validated on every hop.
import { lookup as dnsLookup } from 'node:dns/promises';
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
  /** Host (`a.ch`, `a.ch:8080`): a redirect to any other host ends the probe with that 3xx status. */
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
  body?: string;
}

const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal']);

function ipv4Blocked(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 || a === 10 || a === 127 ||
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
  const mapped = /^(?:0{0,4}:){1,5}ffff:(.+)$/.exec(ip) ?? /^::ffff:(.+)$/.exec(ip);
  if (mapped) {
    const tail = mapped[1];
    if (tail.includes('.')) return ipv4Blocked(tail);
    const [hi, lo] = tail.split(':').map((h) => parseInt(h, 16));
    return ipv4Blocked(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (ip === '::' || ip === '::1') return true;
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

async function defaultLookup(host: string): Promise<string[]> {
  return (await dnsLookup(host, { all: true })).map((a) => a.address);
}

async function assertAllowed(url: URL, lookup: (host: string) => Promise<string[]>): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('blocked-target');
  const host = url.hostname.toLowerCase();
  if (host === '' || BLOCKED_HOSTS.has(host) || host.endsWith('.localhost') || host.startsWith('[') || isIP(host) !== 0) {
    throw new Error('blocked-target');
  }
  const addresses = await lookup(host);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) throw new Error('blocked-target');
}

/** Fetches `url` (HEAD or GET) and returns the status of the final response. Throws Error('blocked-target') on refusal. */
export async function guardedFetch(
  url: string,
  init: { method: 'HEAD' | 'GET'; timeoutMs: number },
  opts: GuardedFetchOptions = {},
): Promise<GuardedFetchResult> {
  const lookup = opts.lookup ?? defaultLookup;
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  const maxRedirects = opts.maxRedirects ?? 5;
  let current = url;
  for (let hop = 0; ; hop++) {
    const target = new URL(current);
    await assertAllowed(target, lookup);
    const res = await fetchImpl(current, { method: init.method, redirect: 'manual', signal: AbortSignal.timeout(init.timeoutMs) });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (location === null) {
      if (opts.wantBody && init.method === 'GET') return { status: res.status, finalUrl: current, body: await res.text() };
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status, finalUrl: current };
    }
    await res.body?.cancel().catch(() => undefined);
    const next = new URL(location, target);
    if (opts.sameHostAs !== undefined && next.host !== opts.sameHostAs) return { status: res.status, finalUrl: current };
    if (hop >= maxRedirects) throw new Error('blocked-target');
    current = next.href;
  }
}
