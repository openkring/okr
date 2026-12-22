import { afterEach, describe, expect, it, vi } from 'vitest';

import { driveCreateFolder, driveDownloadText, driveFindChild, driveFolderAlive, driveListChildren, driveUploadText } from './drive-client';
import { decadeFolderName, ensureDayFolder } from './drive-day-folder';

const FOLDER = 'application/vnd.google-apps.folder';

interface Call { url: string; init?: RequestInit }

/** A fake Drive: folders keyed by parent; records every request. */
function fakeDrive(tree: Record<string, { id: string; name: string; mimeType?: string }[]>) {
  const calls: Call[] = [];
  let next = 1;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const u = new URL(url);
    if (init?.method === 'POST' && u.pathname === '/drive/v3/files') {
      const body = JSON.parse(String(init.body)) as { name: string; parents: string[] };
      const id = `new${next++}`;
      (tree[body.parents[0]] ??= []).push({ id, name: body.name, mimeType: FOLDER });
      return new Response(JSON.stringify({ id }), { status: 200 });
    }
    const q = u.searchParams.get('q') ?? '';
    const parent = /'([^']+)' in parents/.exec(q)?.[1] ?? '';
    const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1];
    const files = (tree[parent] ?? []).filter((f) => name === undefined || f.name === name.replace(/\\(.)/g, '$1'));
    return new Response(JSON.stringify({ files }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, tree };
}

afterEach(() => vi.unstubAllGlobals());

describe('drive-client write helpers', () => {
  it('driveFindChild escapes a quote and a backslash in the name', async () => {
    const { calls } = fakeDrive({ p: [{ id: 'x', name: "O'Neil", mimeType: FOLDER }] });
    expect(await driveFindChild('t', 'p', "O'Neil", 'folder')).toEqual(['x']);
    const q = new URL(calls[0].url).searchParams.get('q') ?? '';
    expect(q).toContain("name = 'O\\'Neil'");
    expect(q).toContain(`mimeType = '${FOLDER}'`);
    expect(q).toContain('trashed = false');
  });

  it('driveListChildren returns id, name and mimeType', async () => {
    fakeDrive({ p: [{ id: 'a', name: '20260820diary.md', mimeType: 'text/markdown' }] });
    expect(await driveListChildren('t', 'p')).toEqual([{ id: 'a', name: '20260820diary.md', mimeType: 'text/markdown' }]);
  });

  it('driveCreateFolder posts the folder metadata', async () => {
    const { calls } = fakeDrive({});
    expect(await driveCreateFolder('t', '08', 'year')).toBe('new1');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ name: '08', parents: ['year'], mimeType: FOLDER });
  });

  it('driveUploadText POSTs a multipart body with the metadata part first', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'f1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await driveUploadText('t', { parentId: 'day', name: '20260820diary.md' }, 'Grüezi\n')).toBe('f1');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id');
    expect(init.method).toBe('POST');
    const body = String(init.body);
    const meta = body.indexOf('{"name":"20260820diary.md","parents":["day"],"mimeType":"text/markdown"}');
    expect(meta).toBeGreaterThan(0);
    expect(body.indexOf('Grüezi\n')).toBeGreaterThan(meta);
    expect(String((init.headers as Record<string, string>)['Content-Type'])).toMatch(/^multipart\/related; boundary=/);
  });

  it('driveUploadText PATCHes an existing file', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'f1' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await driveUploadText('t', { fileId: 'f1' }, 'x');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://www.googleapis.com/upload/drive/v3/files/f1?uploadType=multipart&fields=id');
    expect(init.method).toBe('PATCH');
  });

  it('driveDownloadText reads the media of a file and throws on an error status', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.includes('/files/ok') ? new Response('Inhalt', { status: 200 }) : new Response('{"error":{"message":"nope"}}', { status: 404 })));
    expect(await driveDownloadText('t', 'ok')).toBe('Inhalt');
    await expect(driveDownloadText('t', 'gone')).rejects.toThrow(/404/);
  });
});

describe('ensureDayFolder', () => {
  it('names the decade 202x, and 203x for 2031', () => {
    expect(decadeFolderName('20260820')).toBe('202x');
    expect(decadeFolderName('20310101')).toBe('203x');
  });

  it('finds an existing titled day folder without creating anything', async () => {
    const { calls } = fakeDrive({
      root: [{ id: 'dec', name: '202x', mimeType: FOLDER }],
      dec: [{ id: 'y', name: '2026', mimeType: FOLDER }],
      y: [{ id: 'm', name: '08', mimeType: FOLDER }],
      m: [{ id: 'day', name: '20260820doToteFische', mimeType: FOLDER }, { id: 'o', name: '20260821fr', mimeType: FOLDER }],
    });
    expect(await ensureDayFolder('t', 'root', '20260820')).toEqual({ id: 'day', created: false });
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });

  it('creates only the missing levels', async () => {
    const { calls, tree } = fakeDrive({
      root: [{ id: 'dec', name: '202x', mimeType: FOLDER }],
      dec: [{ id: 'y', name: '2026', mimeType: FOLDER }],
    });
    const result = await ensureDayFolder('t', 'root', '20260820');
    expect(result).toEqual({ id: 'new2', created: true });
    const posts = calls.filter((c) => c.init?.method === 'POST').map((c) => JSON.parse(String(c.init?.body)).name);
    expect(posts).toEqual(['08', '20260820do']);
    expect(tree['new1'].map((f) => f.name)).toEqual(['20260820do']);
  });

  it('with create false creates nothing and reports the day as missing', async () => {
    const { calls } = fakeDrive({ root: [{ id: 'dec', name: '202x', mimeType: FOLDER }] });
    expect(await ensureDayFolder('t', 'root', '20260820', false)).toEqual({ id: '', created: true });
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
  });

  it('reports two candidate day folders as ambiguous', async () => {
    fakeDrive({
      root: [{ id: 'dec', name: '202x', mimeType: FOLDER }],
      dec: [{ id: 'y', name: '2026', mimeType: FOLDER }],
      y: [{ id: 'm', name: '08', mimeType: FOLDER }],
      m: [{ id: 'a', name: '20260820do', mimeType: FOLDER }, { id: 'b', name: '20260820doKopie', mimeType: FOLDER }],
    });
    expect(await ensureDayFolder('t', 'root', '20260820')).toEqual({ ambiguous: true });
  });

  it('reports two folders of the same name at a level as ambiguous', async () => {
    fakeDrive({ root: [{ id: 'a', name: '202x', mimeType: FOLDER }, { id: 'b', name: '202x', mimeType: FOLDER }] });
    expect(await ensureDayFolder('t', 'root', '20260820')).toEqual({ ambiguous: true });
  });

  it('refuses a malformed date before any request', async () => {
    const { calls } = fakeDrive({});
    await expect(ensureDayFolder('t', 'root', '2026-08-20')).rejects.toThrow(/date/);
    expect(calls).toHaveLength(0);
  });
});

describe('drive-client — deferred minors', () => {
  it('driveListChildren follows nextPageToken', async () => {
    const pages: Record<string, unknown> = {
      '': { files: [{ id: 'a', name: 'a.md', mimeType: 'text/markdown' }], nextPageToken: 'p2' },
      p2: { files: [{ id: 'b', name: 'b.md', mimeType: 'text/markdown' }] },
    };
    const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(pages[new URL(url).searchParams.get('pageToken') ?? '']), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect((await driveListChildren('t', 'p')).map((f) => f.id)).toEqual(['a', 'b']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('driveFolderAlive: a live folder, a trashed one, a missing one', async () => {
    const answers: Record<string, Response> = {
      live: new Response(JSON.stringify({ id: 'live', trashed: false, mimeType: FOLDER }), { status: 200 }),
      gone: new Response(JSON.stringify({ id: 'gone', trashed: true, mimeType: FOLDER }), { status: 200 }),
      none: new Response('{}', { status: 404 }),
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => answers[new URL(url).pathname.split('/').pop() ?? '']));
    expect(await driveFolderAlive('t', 'live')).toBe(true);
    expect(await driveFolderAlive('t', 'gone')).toBe(false);
    expect(await driveFolderAlive('t', 'none')).toBe(false);
  });
});
