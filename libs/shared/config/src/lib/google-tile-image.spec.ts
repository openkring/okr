import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { googleTileImage } from './google-tile-image';

const headers = async () => ({ 'X-Ios-Bundle-Identifier': 'org.bkaiser.scs' });

describe('googleTileImage', () => {
  const fetchMock = vi.fn();
  const revoke = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    revoke.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:tile', revokeObjectURL: revoke }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('requests the tile with the headers and shows it', async () => {
    fetchMock.mockResolvedValue({ ok: true, blob: async () => new Blob() });
    const done = vi.fn();
    const img = googleTileImage('https://tile/1', headers, done);
    await vi.waitFor(() => expect(img.src).toBe('blob:tile'));
    expect(fetchMock).toHaveBeenCalledWith('https://tile/1', { headers: { 'X-Ios-Bundle-Identifier': 'org.bkaiser.scs' } });
    img.onload?.(new Event('load'));
    expect(done).toHaveBeenCalledWith(undefined);
    expect(revoke).toHaveBeenCalledWith('blob:tile');
  });

  it('reports a refused tile and a lost connection', async () => {
    const done = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 403 });
    googleTileImage('https://tile/1', headers, done);
    await vi.waitFor(() => expect(done).toHaveBeenCalledWith(new Error('tile 403')));
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    googleTileImage('https://tile/1', headers, done);
    await vi.waitFor(() => expect(done).toHaveBeenCalledWith(new Error('offline')));
  });
});
