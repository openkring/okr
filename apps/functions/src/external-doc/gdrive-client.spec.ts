import { describe, expect, it, vi } from 'vitest';
import {
  buildAuthorizeUrl,
  exchangeCode,
  ExportTooLargeError,
  fetchBytes,
  getFileMeta,
  refreshAccess,
  revokeToken,
  stopChannel,
  TokenRevokedError,
  UpstreamGoneError,
  watchFile,
} from './gdrive-client';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('buildAuthorizeUrl', () => {
  it('requests offline access with consent and the narrow scopes', () => {
    const u = new URL(buildAuthorizeUrl('cid', 'https://x/cb', 'st.ate'));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file openid email');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('include_granted_scopes')).toBe('false');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('state')).toBe('st.ate');
  });
});

describe('exchangeCode', () => {
  it('returns tokens, email and scopes', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: 'a', refresh_token: 'r', scope: 'openid email s3' }))
      .mockResolvedValueOnce(json({ email: 'x@y.ch' }));
    const res = await exchangeCode('code', 'https://x/cb', 'cid', 'sec', fetchFn);
    expect(res).toEqual({ refreshToken: 'r', accessToken: 'a', email: 'x@y.ch', scopes: ['openid', 'email', 's3'] });
    expect(fetchFn.mock.calls[1][0]).toBe('https://openidconnect.googleapis.com/v1/userinfo');
  });

  it('throws without leaking the code on failure', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ error: 'invalid_request' }, 400));
    const err = await exchangeCode('SECRETCODE', 'https://x/cb', 'cid', 'sec', fetchFn).catch((e) => e);
    expect(err.message).toContain('400');
    expect(err.message).not.toContain('SECRETCODE');
  });
});

describe('refreshAccess', () => {
  it('returns the access token', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ access_token: 'acc' }));
    expect(await refreshAccess('r', 'cid', 'sec', fetchFn)).toBe('acc');
  });

  it('maps 400 invalid_grant to TokenRevokedError', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ error: 'invalid_grant' }, 400));
    await expect(refreshAccess('r', 'cid', 'sec', fetchFn)).rejects.toBeInstanceOf(TokenRevokedError);
  });

  it('maps other failures to a plain Error', async () => {
    for (const [status, body] of [
      [400, { error: 'invalid_client' }],
      [503, {}],
    ] as const) {
      const fetchFn = vi.fn().mockResolvedValue(json(body, status));
      const err = await refreshAccess('REFRESHTOK', 'cid', 'sec', fetchFn).catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(TokenRevokedError);
      expect(err.message).not.toContain('REFRESHTOK');
    }
  });
});

describe('getFileMeta', () => {
  it('requests the fields and parses the response', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(json({ name: 'n', mimeType: 'm', version: '7', webViewLink: 'l', trashed: false, size: '12' }));
    const meta = await getFileMeta('tok', 'F1', fetchFn);
    expect(meta).toEqual({ name: 'n', mimeType: 'm', version: '7', webViewLink: 'l', trashed: false, size: 12 });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain('/files/F1?');
    expect(decodeURIComponent(url)).toContain('fields=name,mimeType,version,webViewLink,trashed,size');
    expect(init.headers.Authorization).toBe('Bearer tok');
  });

  it('maps 404 to UpstreamGoneError without the file id', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({}, 404));
    const err = await getFileMeta('tok', 'SECRETFILE', fetchFn).catch((e) => e);
    expect(err).toBeInstanceOf(UpstreamGoneError);
    expect(err.message).not.toContain('SECRETFILE');
  });
});

describe('fetchBytes', () => {
  it('exports as pdf', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const out = await fetchBytes('tok', 'F1', { kind: 'export', mimeType: 'application/pdf' }, fetchFn);
    expect(Array.from(out)).toEqual([1, 2, 3]);
    expect(fetchFn.mock.calls[0][0]).toContain('/files/F1/export?mimeType=application%2Fpdf');
  });

  it('downloads with alt=media', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response(new Uint8Array([9])));
    await fetchBytes('tok', 'F1', { kind: 'download', mimeType: 'application/pdf' }, fetchFn);
    expect(fetchFn.mock.calls[0][0]).toContain('/files/F1?alt=media');
  });

  it('maps exportSizeLimitExceeded to ExportTooLargeError', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ error: { errors: [{ reason: 'exportSizeLimitExceeded' }] } }, 403));
    await expect(
      fetchBytes('tok', 'F1', { kind: 'export', mimeType: 'application/pdf' }, fetchFn),
    ).rejects.toBeInstanceOf(ExportTooLargeError);
  });

  it('maps 404 to UpstreamGoneError and other failures to Error', async () => {
    const plan = { kind: 'download', mimeType: 'application/pdf' } as const;
    await expect(
      fetchBytes('tok', 'F1', plan, vi.fn().mockResolvedValue(json({}, 404))),
    ).rejects.toBeInstanceOf(UpstreamGoneError);
    const err = await fetchBytes('tok', 'F1', plan, vi.fn().mockResolvedValue(new Response('x', { status: 403 }))).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(ExportTooLargeError);
  });
});

describe('watchFile', () => {
  it('posts the channel and returns a numeric expiration', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ resourceId: 'res', expiration: '1700000000000' }));
    const out = await watchFile('tok', 'F1', 'ch', 'https://hook', 'ctok', 1700000000000, fetchFn);
    expect(out).toEqual({ resourceId: 'res', expiration: 1700000000000 });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain('/files/F1/watch');
    expect(JSON.parse(init.body)).toEqual({
      id: 'ch',
      type: 'web_hook',
      address: 'https://hook',
      token: 'ctok',
      expiration: 1700000000000,
    });
  });
});

describe('watchFile validation', () => {
  it('throws UpstreamGoneError on 404 (file deleted)', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({}, 404));
    await expect(watchFile('tok', 'F1', 'ch', 'https://hook', 'ctok', 1, fetchFn)).rejects.toBeInstanceOf(UpstreamGoneError);
  });

  it('throws a plain Error on an incomplete response', async () => {
    for (const body of [{ expiration: '1' }, { resourceId: 'r' }, { resourceId: 'r', expiration: 'x' }]) {
      const fetchFn = vi.fn().mockResolvedValue(json(body));
      await expect(watchFile('tok', 'F1', 'ch', 'https://hook', 'ctok', 1, fetchFn)).rejects.toThrow('incomplete');
    }
  });
});

describe('stopChannel', () => {
  it('treats 404 as already gone', async () => {
    await expect(stopChannel('tok', 'ch', 'res', vi.fn().mockResolvedValue(json({}, 404)))).resolves.toBeUndefined();
  });
  it('throws on other failures', async () => {
    await expect(stopChannel('tok', 'ch', 'res', vi.fn().mockResolvedValue(json({}, 500)))).rejects.toThrow('500');
  });
});

describe('revokeToken', () => {
  it('treats 400 invalid_token as already revoked', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ error: 'invalid_token' }, 400));
    await expect(revokeToken('t', fetchFn)).resolves.toBeUndefined();
  });
  it('throws on other failures', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ error: 'server_error' }, 500));
    await expect(revokeToken('t', fetchFn)).rejects.toThrow('500');
  });

  it('sends the token in the body, not the URL', async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    await revokeToken('SECRETTOK', fetchFn);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://oauth2.googleapis.com/revoke');
    expect(url).not.toContain('?');
    expect(String(init.body)).toContain('token=SECRETTOK');
  });
});
