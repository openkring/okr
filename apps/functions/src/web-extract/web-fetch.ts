import axios from 'axios';
import type { Readable } from 'stream';

import { assertPublicResolvedUrl, assertPublicUrlShape, guardedLookup } from '../_gateway/ssrf';
import { ExtractError, statusError, toExtractError } from './extract-error';
import { isPathAllowed } from './robots.util';

/** The name we give ourselves, in the request and when reading robots.txt. Never a browser's (spec 1.230 §4). */
export const AGENT_NAME = 'WebAddressReader';
const USER_AGENT = `${AGENT_NAME}/1.0`;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 5;
const MAX_ROBOTS_BYTES = 512 * 1024;

/** Networks that do not allow automated reading: answered without a request. */
const REFUSED_HOSTS = ['linkedin.com', 'facebook.com', 'fb.com', 'instagram.com', 'x.com', 'twitter.com', 'xing.com', 'tiktok.com'];

export interface RawResponse { status: number; location: string; contentType: string; body: Buffer }
export interface FetchedResource { url: string; movedTo: string; contentType: string; body: Buffer }
export interface WebFetchDeps {
  /** one request, no redirects; the body is cut at maxBytes */
  request: (url: string, maxBytes: number) => Promise<RawResponse>;
  /** DNS seam for tests */
  lookup?: (host: string) => Promise<string[]>;
}

export function isRefusedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return REFUSED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Reads at most maxBytes of the (decompressed) stream and drops the rest. */
async function readCapped(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const part = Buffer.from(chunk as Buffer);
    chunks.push(part.subarray(0, maxBytes - size));
    size += part.length;
    if (size >= maxBytes) break; // leaving the loop destroys the stream
  }
  return Buffer.concat(chunks);
}

async function httpRequest(url: string, maxBytes: number): Promise<RawResponse> {
  // `timeout` covers the silence between bytes, the signal the whole download
  const response = await axios.get<Readable>(url, {
    responseType: 'stream',
    maxRedirects: 0,
    timeout: TIMEOUT_MS,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    proxy: false,
    validateStatus: () => true,
    lookup: guardedLookup() as never,
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
  });
  const header = (name: string): string => String(response.headers[name] ?? '');
  const usable = response.status >= 200 && response.status < 300;
  if (!usable) response.data.destroy();
  return {
    status: response.status,
    location: header('location'),
    contentType: header('content-type'),
    body: usable ? await readCapped(response.data, maxBytes) : Buffer.alloc(0),
  };
}

/** Downloads public resources for one run: guard, robots.txt and refusals on every hop (spec 1.230 §4). */
export class WebFetcher {
  private readonly robots = new Map<string, Promise<string>>();

  public constructor(private readonly deps: WebFetchDeps = { request: httpRequest }) {}

  public async fetch(startUrl: string, maxBytes: number): Promise<FetchedResource> {
    try {
      let url = startUrl;
      let movedTo = '';
      let permanent = true; // a temporary hop anywhere in the chain means the stored address is still right
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const target = await this.guard(url);
        if (!isPathAllowed(await this.robotsOf(target), target.pathname + target.search, AGENT_NAME)) throw new ExtractError('refused');
        const response = await this.deps.request(target.href, maxBytes);
        if (response.status >= 300 && response.status < 400 && response.location) {
          permanent &&= response.status === 301 || response.status === 308;
          url = new URL(response.location, target).href;
          if (permanent) movedTo = url;
          continue;
        }
        const code = statusError(response.status);
        if (code) throw new ExtractError(code);
        return { url: target.href, movedTo, contentType: response.contentType, body: response.body };
      }
      throw new ExtractError('unavailable');
    } catch (e) {
      throw toExtractError(e);
    }
  }

  private async guard(url: string): Promise<URL> {
    const parsed = assertPublicUrlShape(url, { allowHttp: true });
    if (isRefusedHost(parsed.hostname)) throw new ExtractError('refused');
    await assertPublicResolvedUrl(url, { allowHttp: true, lookup: this.deps.lookup });
    return parsed;
  }

  private robotsOf(url: URL): Promise<string> {
    let pending = this.robots.get(url.origin);
    if (!pending) this.robots.set(url.origin, (pending = this.loadRobots(new URL('/robots.txt', url))));
    return pending;
  }

  /** RFC 9309: missing (4xx) means allowed, a server error means do not read; redirects are followed, guarded. */
  private async loadRobots(start: URL): Promise<string> {
    let url = start.href;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const target = await this.guard(url);
      const response = await this.deps.request(target.href, MAX_ROBOTS_BYTES);
      if (response.status >= 300 && response.status < 400 && response.location) {
        url = new URL(response.location, target).href;
        continue;
      }
      if (response.status >= 500) throw new ExtractError('unavailable');
      if (response.status === 429) throw new ExtractError('refused');
      return response.status < 300 ? response.body.toString('utf8') : '';
    }
    return '';
  }
}
