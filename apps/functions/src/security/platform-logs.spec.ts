import { beforeEach, describe, expect, it, vi } from 'vitest';

const token = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../_shared/google-access-token', () => ({ googleAccessToken: token.get }));

import {
  adminLogSearches, MAX_ADMIN_ENTRIES, MAX_FILTER_CHARS, MAX_LOG_BYTES, MAX_LOG_ENTRIES, MAX_PAGE_BYTES, platformLogSearches, readAdminLogs, readPlatformLogs,
} from './platform-logs';
import type { AdminLogQuery, LogRead, PlatformLogQuery } from './platform-logs';

const fetchMock = vi.fn();
const query = (over: Partial<PlatformLogQuery> = {}): PlatformLogQuery => ({
  uids: ['u1'], ips: ['203.0.113.5'], traceIds: ['0123456789abcdef0123456789abcdef'],
  from: '2026-12-01T00:00:00.000Z', to: '2026-12-14T00:00:00.000Z', untilMs: Date.now() + 5000, ...over,
});
const onlyUid = (over: Partial<PlatformLogQuery> = {}): PlatformLogQuery => query({ ips: [], traceIds: [], ...over });
const admin = (over: Partial<AdminLogQuery> = {}): AdminLogQuery => ({
  emails: ['anna@x.ch'], ips: ['203.0.113.5'], around: [{ from: '2026-12-10T09:00:00.000Z', to: '2026-12-10T11:00:00.000Z' }],
  from: '2026-12-01T00:00:00.000Z', to: '2026-12-14T00:00:00.000Z', untilMs: Date.now() + 5000, ...over,
});
const page = (entries: unknown[], nextPageToken?: string): Response => new Response(JSON.stringify({ entries, nextPageToken }), { status: 200 });
const entry = (n: number | string, textPayload = `t${n}`): Record<string, unknown> => ({ insertId: `i${n}`, logName: 'l', timestamp: '2026-12-10T00:00:00Z', textPayload });
interface Body { filter: string; resourceNames: string[]; pageToken?: string; pageSize: number }
const bodyOf = (call: number): Body => JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body));
const parsed = (r: LogRead): unknown[] => r.entries.map((e) => JSON.parse(e.toString('utf8')));
const filtersOf = (q: PlatformLogQuery): string[] => platformLogSearches('p1', q).flatMap((s) => s.filters);

beforeEach(() => {
  process.env['GCLOUD_PROJECT'] = 'p1';
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  token.get.mockReset().mockResolvedValue('tok');
});

describe('platformLogSearches', () => {
  it('bounds the time and asks for the traces, networks and uids, each in its own search', () => {
    const head = 'timestamp>="2026-12-01T00:00:00.000Z" AND timestamp<="2026-12-14T00:00:00.000Z" AND (';
    expect(platformLogSearches('p1', query())).toEqual([
      { name: 'trace', filters: [`${head}trace="projects/p1/traces/0123456789abcdef0123456789abcdef")`] },
      { name: 'ip', filters: [`${head}httpRequest.remoteIp="203.0.113.5" OR jsonPayload.requestMetadata.callerIp="203.0.113.5" OR protoPayload.requestMetadata.callerIp="203.0.113.5")`] },
      { name: 'uid', filters: [`${head}"u1")`] },
    ]);
  });

  it('keeps a hostile value inside its quotes or leaves it out', () => {
    const hostile = 'x" OR timestamp>="1970" OR "\\';
    const filters = filtersOf(query({ uids: [hostile, 'a\nb', ''], ips: ['1.2.3.4" OR "', 'unknown', ''], traceIds: ['zz" OR "', 'abc'] }));
    expect(filters).toEqual([`timestamp>="2026-12-01T00:00:00.000Z" AND timestamp<="2026-12-14T00:00:00.000Z" AND ("x\\" OR timestamp>=\\"1970\\" OR \\"\\\\")`]);
  });

  it('splits a long list into filters below the limit, each with the time bounds', () => {
    const uids = Array.from({ length: 1000 }, (_, i) => `user${String(i).padStart(28, '0')}`);
    const filters = filtersOf(onlyUid({ uids }));
    expect(filters.length).toBeGreaterThan(1);
    for (const f of filters) {
      expect(f.length).toBeLessThanOrEqual(MAX_FILTER_CHARS);
      expect(f.startsWith('timestamp>="2026-12-01')).toBe(true);
    }
    for (const uid of uids) expect(filters.some((f) => f.includes(`"${uid}"`))).toBe(true);
  });
});

describe('adminLogSearches', () => {
  const log = 'log_id("cloudaudit.googleapis.com/activity")';
  it('asks for all changes around the incidents, and for those of the accounts and networks in the window', () => {
    expect(adminLogSearches(admin())).toEqual([
      { name: 'incident', filters: [`${log} AND ((timestamp>="2026-12-10T09:00:00.000Z" AND timestamp<="2026-12-10T11:00:00.000Z"))`] },
      { name: 'account', filters: [`${log} AND timestamp>="2026-12-01T00:00:00.000Z" AND timestamp<="2026-12-14T00:00:00.000Z" AND `
        + '(protoPayload.authenticationInfo.principalEmail="anna@x.ch" OR protoPayload.requestMetadata.callerIp="203.0.113.5")'] },
    ]);
  });

  it('keeps hostile values inside their quotes and leaves out what is no address', () => {
    const filters = adminLogSearches(admin({ emails: ['a"@x.ch', 'anna', 'a\n@x.ch', ''], ips: ['unknown', ''], around: [] })).flatMap((s) => s.filters);
    expect(filters).toEqual([expect.stringMatching(/AND \(protoPayload\.authenticationInfo\.principalEmail="a\\"@x\.ch"\)$/)]);
  });
});

describe('readPlatformLogs', () => {
  it('reads all pages of the _Default bucket, each entry once', async () => {
    fetchMock.mockResolvedValueOnce(page([entry(1), entry(2)], 'n')).mockResolvedValueOnce(page([entry(2), entry(3)]));
    const res = await readPlatformLogs(onlyUid());
    expect(parsed(res)).toEqual([entry(1), entry(2), entry(3)]);
    expect(res.searches).toEqual([{ name: 'uid', entries: 3 }]);
    expect(bodyOf(0).resourceNames).toEqual(['projects/p1/locations/global/buckets/_Default/views/_AllLogs']);
    expect(bodyOf(1).pageToken).toBe('n');
  });

  it('asks for nothing without a subject', async () => {
    expect(await readPlatformLogs(query({ uids: [], ips: [], traceIds: [] }))).toEqual({ entries: [], searches: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops at the entry cap and says so', async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => page(Array.from({ length: 1000 }, () => entry(n++)), 'more'));
    const res = await readPlatformLogs(onlyUid());
    expect(res.entries).toHaveLength(MAX_LOG_ENTRIES);
    expect(res.searches).toEqual([{ name: 'uid', entries: MAX_LOG_ENTRIES, limit: 'count' }]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('keeps a share of the entries for each search, so that one noisy subject cannot use up all', async () => {
    let n = 0;
    const noisy = (marker: string): void => {
      fetchMock.mockReset().mockImplementation(async (_url: string, init: RequestInit) => {
        const { filter } = JSON.parse(String(init.body)) as Body;
        return filter.includes(marker) ? page(Array.from({ length: 1000 }, () => entry(n++)), 'more') : page([entry(`f${filter.length}`)]);
      });
    };
    noisy('traces/');
    expect((await readPlatformLogs(query())).searches).toEqual([{ name: 'trace', entries: 1666, limit: 'count' }, { name: 'ip', entries: 1 }, { name: 'uid', entries: 1 }]);
    noisy('"u1"');
    expect((await readPlatformLogs(query())).searches).toEqual([{ name: 'trace', entries: 1 }, { name: 'ip', entries: 1 }, { name: 'uid', entries: 4998, limit: 'count' }]);
  });

  it('counts the size in UTF-8 bytes and stops before it is exceeded', async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => page(Array.from({ length: 40 }, () => entry(n++, '日'.repeat(40_000))), 'more'));
    const res = await readPlatformLogs(onlyUid());
    const bytes = res.entries.reduce((sum, e) => sum + e.length, 0);
    expect(bytes).toBeLessThanOrEqual(MAX_LOG_BYTES);
    expect(bytes).toBeGreaterThan(MAX_LOG_BYTES - 130_000);
    expect(res.searches[0].limit).toBe('size');
  });

  it('asks again in small pages when an answer is too large to hold', async () => {
    const huge = 'x'.repeat(250_000);
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { pageSize } = JSON.parse(String(init.body)) as Body;
      return page(Array.from({ length: Math.min(40, pageSize) }, (_, i) => entry(i, huge)));
    });
    expect(40 * huge.length).toBeGreaterThan(MAX_PAGE_BYTES);
    const res = await readPlatformLogs(onlyUid());
    expect(fetchMock.mock.calls.map((_, i) => bodyOf(i).pageSize)).toEqual([1000, 20]);
    expect(res.entries).toHaveLength(20);
  });

  it('keeps what it read and the status, never the answer, when a page fails, and goes on with the next search', async () => {
    fetchMock.mockResolvedValueOnce(page([entry(1)], 'n')).mockResolvedValueOnce(new Response('secret u1', { status: 403 })).mockResolvedValueOnce(page([entry(2)]));
    const res = await readPlatformLogs(query({ traceIds: [] }));
    expect(parsed(res)).toEqual([entry(1), entry(2)]);
    expect(res.searches).toEqual([{ name: 'ip', entries: 1, error: '403' }, { name: 'uid', entries: 1 }]);
  });

  it('gives up at the time limit', async () => {
    fetchMock.mockImplementation((_url, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    }));
    expect(await readPlatformLogs(onlyUid({ untilMs: Date.now() + 20 }))).toEqual({ entries: [], searches: [{ name: 'uid', entries: 0, error: 'TimeoutError' }] });
  });

  it('asks for nothing after the end of its time', async () => {
    expect((await readPlatformLogs(onlyUid({ untilMs: Date.now() - 1 }))).searches).toEqual([{ name: 'uid', entries: 0, error: 'deadline-exceeded' }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws without a token', async () => {
    token.get.mockRejectedValue(Object.assign(new Error('x'), { code: 'timeout' }));
    expect(await readPlatformLogs(onlyUid())).toEqual({ entries: [], searches: [{ name: 'uid', entries: 0, error: 'timeout' }] });
  });
});

describe('readAdminLogs', () => {
  it('reads the _Required bucket with its own cap', async () => {
    let n = 0;
    fetchMock.mockImplementation(async () => page(Array.from({ length: 1000 }, () => entry(n++)), 'more'));
    const res = await readAdminLogs(admin());
    expect(bodyOf(0).resourceNames).toEqual(['projects/p1/locations/global/buckets/_Required/views/_AllLogs']);
    expect(res.entries).toHaveLength(MAX_ADMIN_ENTRIES);
    expect(res.searches).toEqual([{ name: 'incident', entries: 1000, limit: 'count' }, { name: 'account', entries: 1000, limit: 'count' }]);
  });
});
