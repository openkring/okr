import { afterEach, describe, expect, it, vi } from 'vitest';

const nativeRead = vi.fn();
vi.mock('@capacitor/clipboard', () => ({ Clipboard: { read: () => nativeRead() } }));

import { canReadClipboardImages, ClipboardDeniedError, readClipboardImages } from './clipboard.util';

const item = (...types: string[]) => ({ types, getType: async (type: string) => new Blob(['x'], { type }) });
const stubWeb = (read?: () => Promise<unknown>) => vi.stubGlobal('navigator', { clipboard: read ? { read } : {} });
const failure = (name: string) => Object.assign(new Error(name), { name });

describe('clipboard.util', () => {
  afterEach(() => { vi.unstubAllGlobals(); nativeRead.mockReset(); });

  it('is offered in the iOS app, never in the Android app, and in browsers that can read', () => {
    stubWeb();
    expect(canReadClipboardImages('ios')).toBe(true);
    expect(canReadClipboardImages('web')).toBe(false);
    stubWeb(async () => []);
    expect(canReadClipboardImages('web')).toBe(true);
    expect(canReadClipboardImages('android')).toBe(false);
  });

  it('starts the browser read within the call (Safari user activation)', () => {
    const read = vi.fn(async () => []);
    stubWeb(read);
    void readClipboardImages('web');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('returns the images with a name each and skips text', async () => {
    stubWeb(async () => [item('text/html', 'image/png'), item('text/plain'), item('image/jpeg')]);
    const files = await readClipboardImages('web');
    expect(files.map((f) => f.type)).toEqual(['image/png', 'image/jpeg']);
    expect(files[0].name).toMatch(/^image-\d+\.png$/);
    expect(files[1].name).toMatch(/^image-\d+-1\.jpg$/);
  });

  it('tells a refused access from an empty clipboard, and passes on anything else', async () => {
    stubWeb(async () => { throw failure('NotAllowedError'); });
    await expect(readClipboardImages('web')).rejects.toBeInstanceOf(ClipboardDeniedError);
    stubWeb(async () => { throw failure('DataError'); });
    expect(await readClipboardImages('web')).toEqual([]);
    stubWeb(async () => { throw failure('TypeError'); });
    await expect(readClipboardImages('web')).rejects.toThrow('TypeError');
  });

  it('iOS: decodes the image of the plugin', async () => {
    nativeRead.mockResolvedValue({ type: 'image/png', value: 'data:image/png;base64,' + btoa('abc') });
    const [file] = await readClipboardImages('ios');
    expect(file.type).toBe('image/png');
    expect(file.size).toBe(3);
  });

  it('iOS: text or an empty clipboard is no image', async () => {
    nativeRead.mockResolvedValue({ type: 'text/plain', value: 'hi' });
    expect(await readClipboardImages('ios')).toEqual([]);
    nativeRead.mockRejectedValue(new Error('There is no data on the clipboard'));
    expect(await readClipboardImages('ios')).toEqual([]);
  });
});
