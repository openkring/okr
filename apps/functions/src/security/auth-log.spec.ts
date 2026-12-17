import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/app', () => ({
  applicationDefault: () => ({ getAccessToken: async () => ({ access_token: 'tok', expires_in: 3600 }) }),
}));

import { parseAuthLogEntry, readPasswordSignIns } from './auth-log';

const METHOD = 'google.cloud.identitytoolkit.v1.AuthenticationService.SignInWithPassword';
const FAILED = {
  insertId: 'a1',
  timestamp: '2026-12-17T11:37:00.993Z',
  jsonPayload: {
    methodName: METHOD,
    status: { code: 3, message: 'INVALID_LOGIN_CREDENTIALS' },
    requestMetadata: { callerIp: '203.0.113.7', callerSuppliedUserAgent: 'Mozilla/5.0' },
    request: { returnSecureToken: true, email: 'Anna@Example.org' },
  },
};
const OK = {
  insertId: 'a2',
  timestamp: '2026-12-17T11:38:00.000Z',
  jsonPayload: {
    methodName: METHOD,
    status: {}, // the log's shape of a success
    requestMetadata: { callerIp: '203.0.113.7', callerSuppliedUserAgent: 'Mozilla/5.0' },
    request: { returnSecureToken: true, email: 'Anna@Example.org' },
    response: { localId: 'uid1', email: 'anna@example.org' },
  },
};
const withStatus = (message: string) => ({ ...FAILED, jsonPayload: { ...FAILED.jsonPayload, status: { code: 3, message } } });

describe('parseAuthLogEntry', () => {
  it('parses a failure', () => {
    expect(parseAuthLogEntry(FAILED)).toEqual({
      id: 'a1', at: '2026-12-17T11:37:00.993Z', email: 'anna@example.org', uid: '',
      ip: '203.0.113.7', userAgent: 'Mozilla/5.0', outcome: 'failed', proxied: false,
    });
  });

  it('parses a success with its uid', () => {
    expect(parseAuthLogEntry(OK)).toMatchObject({ outcome: 'ok', uid: 'uid1', email: 'anna@example.org' });
  });

  it.each([['an absent status', undefined], ['code 0', { code: 0 }], ['an empty message', { message: '' }]])('%s is a success', (_name, status) => {
    expect(parseAuthLogEntry({ ...OK, jsonPayload: { ...OK.jsonPayload, status } })).toMatchObject({ outcome: 'ok', uid: 'uid1' });
  });

  it('a status with only a code is no success', () => {
    expect(parseAuthLogEntry({ ...OK, jsonPayload: { ...OK.jsonPayload, status: { code: 13 } } })).toMatchObject({ outcome: 'other', uid: '' });
  });

  it('TOO_MANY_ATTEMPTS_TRY_LATER : … is failed', () => {
    expect(parseAuthLogEntry(withStatus('TOO_MANY_ATTEMPTS_TRY_LATER : Access to this account has been disabled'))?.outcome).toBe('failed');
  });

  it('an App Check refusal is other', () => {
    const raw = { ...FAILED, jsonPayload: { ...FAILED.jsonPayload, status: { code: 16, message: 'The App Check token is invalid.' } } };
    expect(parseAuthLogEntry(raw)?.outcome).toBe('other');
  });

  it('returnSecureToken false is proxied', () => {
    const raw = { ...OK, jsonPayload: { ...OK.jsonPayload, request: { returnSecureToken: false, email: 'a@b.ch' } } };
    expect(parseAuthLogEntry(raw)?.proxied).toBe(true);
  });

  it('normalises the timestamp to exactly milliseconds', () => {
    expect(parseAuthLogEntry({ ...FAILED, timestamp: '2026-12-17T11:37:00.993123456Z' })?.at).toBe('2026-12-17T11:37:00.993Z');
    expect(parseAuthLogEntry({ ...FAILED, timestamp: '2026-12-17T11:37:00Z' })?.at).toBe('2026-12-17T11:37:00.000Z');
  });

  it('a malformed entry gives undefined', () => {
    for (const raw of [undefined, null, 'x', 7, {}, { insertId: 'x' }, { ...FAILED, timestamp: 'nope' }, { ...FAILED, timestamp: 5 },
      { ...FAILED, insertId: undefined }, { ...FAILED, jsonPayload: 'x' },
      { ...FAILED, jsonPayload: { ...FAILED.jsonPayload, request: { returnSecureToken: true } } },
      { ...FAILED, jsonPayload: { ...FAILED.jsonPayload, request: { email: 4 } } },
      { ...FAILED, jsonPayload: { ...FAILED.jsonPayload, methodName: 'google.x.CreateAuthUri' } }]) {
      expect(parseAuthLogEntry(raw)).toBeUndefined();
    }
  });

  it('tolerates wrongly typed optional fields', () => {
    const raw = { ...FAILED, jsonPayload: { ...FAILED.jsonPayload, status: 'x', requestMetadata: 3, response: [] } };
    expect(parseAuthLogEntry(raw)).toMatchObject({ outcome: 'ok', ip: '', userAgent: '', uid: '' });
  });
});

describe('readPasswordSignIns', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    process.env['GCLOUD_PROJECT'] = 'proj-x';
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env['GCLOUD_PROJECT']; });

  const page = (entries: unknown[], nextPageToken?: string) => ({ ok: true, status: 200, json: async () => ({ entries, nextPageToken }) });

  it('sends the filter, newest first, and returns the parsed entries', async () => {
    fetchMock.mockResolvedValueOnce(page([FAILED, { junk: true }, OK]));
    const r = await readPasswordSignIns(new Date('2026-12-17T11:00:00.000Z'));
    expect(r.truncated).toBe(false);
    expect(r.entries.map(e => e.id)).toEqual(['a1', 'a2']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://logging.googleapis.com/v2/entries:list');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer tok');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ resourceNames: ['projects/proj-x'], orderBy: 'timestamp desc', pageSize: 1000 });
    expect(body.filter).toBe(
      'logName="projects/proj-x/logs/identitytoolkit.googleapis.com%2Frequests"\n' +
      'AND jsonPayload.methodName:"SignInWithPassword" AND timestamp>="2026-12-17T11:00:00.000Z"',
    );
  });

  it('reads the successes only with their own filter and the same page limit', async () => {
    fetchMock.mockImplementation(async () => page([OK], 'more'));
    const r = await readPasswordSignIns(new Date('2026-12-17T11:00:00.000Z'), { successesOnly: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).filter).toBe(
      'logName="projects/proj-x/logs/identitytoolkit.googleapis.com%2Frequests"\n' +
      'AND jsonPayload.methodName:"SignInWithPassword" AND timestamp>="2026-12-17T11:00:00.000Z" AND jsonPayload.response.localId:*',
    );
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(r).toMatchObject({ truncated: true, entries: expect.arrayContaining([expect.objectContaining({ outcome: 'ok', uid: 'uid1' })]) });
  });

  it('follows nextPageToken and stops after 5 pages with truncated true', async () => {
    fetchMock.mockImplementation(async () => page([FAILED], 'more'));
    const r = await readPasswordSignIns(new Date(0));
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).pageToken).toBe('more');
    expect(r.truncated).toBe(true);
    expect(r.entries).toHaveLength(5);
  });

  it('is not truncated when the last allowed page has no token', async () => {
    fetchMock.mockResolvedValueOnce(page([FAILED], 't')).mockResolvedValueOnce(page([OK]));
    const r = await readPasswordSignIns(new Date(0));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.truncated).toBe(false);
  });

  it('a non-200 answer throws without the body', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403, text: async () => 'secret anna@example.org', json: async () => ({ error: 'anna@example.org' }) });
    const err = await readPasswordSignIns(new Date(0)).catch(e => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('auth-log: Cloud Logging answered 403');
    expect((err as { code?: unknown }).code).toBe(403);
    expect((err as Error).message).not.toContain('anna');
  });

  it('throws before any request without a project id', async () => {
    delete process.env['GCLOUD_PROJECT'];
    await expect(readPasswordSignIns(new Date(0))).rejects.toThrow(/GCLOUD_PROJECT/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
