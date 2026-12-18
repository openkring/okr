import { beforeEach, describe, expect, it, vi } from 'vitest';

const token = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../_shared/google-access-token', () => ({ googleAccessToken: token.get }));

import { MAX_FILTER_CHARS, MAX_LOG_ENTRIES, platformLogFilters, readPlatformLogs } from './platform-logs';
import type { PlatformLogQuery } from './platform-logs';

const fetchMock = vi.fn();
const query = (over: Partial<PlatformLogQuery> = {}): PlatformLogQuery => ({
  uids: ['u1'], ips: ['203.0.113.5'], traceIds: ['0123456789abcdef0123456789abcdef'],
  from: '2026-12-01T00:00:00.000Z', to: '2026-12-14T00:00:00.000Z', timeoutMs: 5000, ...over,
});
const page = (entries: unknown[], nextPageToken?: string): Response => new Response(JSON.stringify({ entries, nextPageToken }), { status: 200 });
const entry = (n: number): unknown => ({ insertId: `i${n}`, logName: 'l', timestamp: '2026-12-10T00:00:00Z', textPayload: `t${n}` });
const bodyOf = (call: number): { filter: string; resourceNames: string[]; pageToken?: string; pageSize: number } =>
  JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body));

beforeEach(() => {
  process.env['GCLOUD_PROJECT'] = 'p1';
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  token.get.mockReset().mockResolvedValue('tok');
});

describe('platformLogFilters', () => {
  it('bounds the time and asks for the uids, networks and traces', () => {
    const filters = platformLogFilters('p1', query());
    expect(filters).toHaveLength(1);
    expect(filters[0]).toBe('timestamp>="2026-12-01T00:00:00.000Z" AND timestamp<="2026-12-14T00:00:00.000Z" AND ("u1"'
      + ' OR httpRequest.remoteIp="203.0.113.5" OR jsonPayload.requestMetadata.callerIp="203.0.113.5" OR protoPayload.requestMetadata.callerIp="203.0.113.5"'
      + ' OR trace="projects/p1/traces/0123456789abcdef0123456789abcdef")');
  });

  it('keeps a hostile value inside its quotes or leaves it out', () => {
    const hostile = 'x" OR timestamp>="1970" OR "\\';
    const filters = platformLogFilters('p1', query({ uids: [hostile, 'a\nb', ''], ips: ['1.2.3.4" OR "x', 'unknown'], traceIds: ['abc" OR "y'] }));
    expect(filters).toHaveLength(1);
    expect(filters[0].endsWith(' AND ("x\\" OR timestamp>=\\"1970\\" OR \\"\\\\")')).toBe(true);
  });

  it('splits a long list into filters below the limit, each with the time bounds', () => {
    const uids = Array.from({ length: 1000 }, (_, i) => `user${String(i).padStart(28, '0')}`);
    const filters = platformLogFilters('p1', query({ uids }));
    expect(filters.length).toBeGreaterThan(1);
    for (const f of filters) {
      expect(f.length).toBeLessThanOrEqual(MAX_FILTER_CHARS);
      expect(f.startsWith('timestamp>="2026-12-01')).toBe(true);
    }
    for (const uid of uids) expect(filters.some((f) => f.includes(`"${uid}"`))).toBe(true);
  });
});

describe('readPlatformLogs', () => {
  it('reads all pages of the _Default bucket, each entry once', async () => {
    fetchMock.mockResolvedValueOnce(page([entry(1), entry(2)], 'n')).mockResolvedValueOnce(page([entry(2), entry(3)]));
    const res = await readPlatformLogs(query());
    expect(res).toEqual({ entries: [entry(1), entry(2), entry(3)], truncated: false });
    expect(bodyOf(0).resourceNames).toEqual(['projects/p1/locations/global/buckets/_Default/views/_AllLogs']);
    expect(bodyOf(1).pageToken).toBe('n');
  });

  it('asks for nothing without a subject', async () => {
    expect(await readPlatformLogs(query({ uids: [], ips: [], traceIds: [] }))).toEqual({ entries: [], truncated: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops at the entry cap and says so', async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => page(Array.from({ length: 1000 }, () => entry(n++)), 'more'));
    const res = await readPlatformLogs(query());
    expect(res.entries).toHaveLength(MAX_LOG_ENTRIES);
    expect(res.truncated).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('keeps what it read and the status, never the answer, when a page fails', async () => {
    fetchMock.mockResolvedValueOnce(page([entry(1)], 'n')).mockResolvedValueOnce(new Response('secret u1', { status: 403 }));
    expect(await readPlatformLogs(query())).toEqual({ entries: [entry(1)], truncated: true, error: '403' });
  });

  it('gives up at the time limit', async () => {
    fetchMock.mockImplementation((_url, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    expect(await readPlatformLogs(query({ timeoutMs: 20 }))).toEqual({ entries: [], truncated: true, error: 'TimeoutError' });
  });

  it('never throws without a token', async () => {
    token.get.mockRejectedValue(Object.assign(new Error('x'), { code: 'timeout' }));
    expect(await readPlatformLogs(query())).toMatchObject({ entries: [], error: 'timeout' });
  });
});
