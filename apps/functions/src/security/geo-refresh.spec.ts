import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'crypto';
import { gzipSync } from 'zlib';

const h = vi.hoisted(() => ({
  openBuffer: vi.fn(),
  getMetadata: vi.fn(),
  save: vi.fn(),
  file: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@maxmind/geoip2-node', () => ({ Reader: { openBuffer: h.openBuffer } }));
// the GeoLite2 files live in the private bucket only (EULA: no redistribution; the default bucket is public via imgix)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => { throw new Error('default bucket must not be used'); } }));
vi.mock('../_storage/private-bucket', () => ({ privateBucket: () => ({ file: (path: string) => { h.file(path); return { getMetadata: h.getMetadata, save: h.save }; } }) }));
vi.mock('firebase-functions/params', () => ({
  defineSecret: (name: string) => ({ name, value: () => `${name}-value` }),
}));
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { GEO_CITY_PATH } from './geo-city';
import { extractMmdb, refreshGeoDatabases, unpackChunkSize } from './geo-refresh';

const DAY = 24 * 60 * 60 * 1000;

/** a minimal ustar archive with one file */
function tar(name: string, content: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'utf8');
  header.write(content.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  header.write('0', 156, 'ascii');
  const pad = Buffer.alloc((512 - (content.length % 512)) % 512);
  return Buffer.concat([header, content, pad]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', h.fetch);
  h.openBuffer.mockReturnValue({});
});

describe('extractMmdb', () => {
  it('finds the .mmdb entry in a gzipped tar', () => {
    const archive = gzipSync(Buffer.concat([
      tar('GeoLite2-Country_2026/COPYRIGHT.txt', Buffer.from('x')),
      tar('GeoLite2-Country_2026/GeoLite2-Country.mmdb', Buffer.from('DATA-1234')),
      Buffer.alloc(1024),
    ]));
    expect(extractMmdb(archive)?.toString()).toBe('DATA-1234');
  });
  it('returns a view of the unpacked archive, not a copy', () => {
    const archive = gzipSync(Buffer.concat([tar('d/a.mmdb', Buffer.from('DATA')), Buffer.alloc(1024)]));
    const mmdb = extractMmdb(archive);
    expect(mmdb?.byteOffset).toBe(512); // right behind the header
    expect(mmdb?.toString()).toBe('DATA');
  });
  it('skips a pax header entry before the real mmdb', () => {
    const pax = tar('PaxHeaders.1/GeoLite2-Country.mmdb', Buffer.from('PAX'));
    pax.write('x', 156, 'ascii'); // typeflag x = extended header
    const archive = gzipSync(Buffer.concat([pax, tar('d/GeoLite2-Country.mmdb', Buffer.from('REAL')), Buffer.alloc(1024)]));
    expect(extractMmdb(archive)?.toString()).toBe('REAL');
  });
  it('returns undefined without an mmdb entry', () => {
    expect(extractMmdb(gzipSync(Buffer.concat([tar('a.txt', Buffer.from('x')), Buffer.alloc(1024)])))).toBeUndefined();
  });
});

describe('unpackChunkSize', () => {
  const MB = 1024 * 1024;
  /** An archive whose last four bytes name `size`. */
  const naming = (size: number): Buffer => {
    const gz = Buffer.alloc(40);
    gz.writeUInt32LE(size, 36);
    return gz;
  };

  it('is one byte more than the unpacked size', () => {
    expect(unpackChunkSize(naming(60 * MB))).toBe(60 * MB + 1);
    expect(unpackChunkSize(gzipSync(Buffer.alloc(100_000)))).toBe(100_001);
  });

  it('is left to zlib for a short file and an implausible size', () => {
    for (const gz of [Buffer.alloc(0), Buffer.alloc(17), naming(0), naming(100), naming(201 * MB), naming(0xffffffff)]) {
      expect(unpackChunkSize(gz)).toBeUndefined();
    }
  });

  it('unpacks a large archive into one buffer of its size', () => {
    const content = randomBytes(300_000);
    const archive = Buffer.concat([tar('d/a.mmdb', content), Buffer.alloc(1024)]);
    const mmdb = extractMmdb(gzipSync(archive));
    expect(mmdb?.equals(content)).toBe(true);
    expect(mmdb?.buffer.byteLength).toBe(archive.length + 1);
  });

  it('a wrong size at the end of the file is an error, as before', () => {
    const gz = gzipSync(tar('d/a.mmdb', Buffer.from('DATA')));
    gz.writeUInt32LE(50_000, gz.length - 4);
    expect(() => extractMmdb(gz)).toThrow();
    expect(() => extractMmdb(Buffer.from('short'))).toThrow();
  });
});

describe('refreshGeoDatabases', () => {
  it('skips files younger than 30 days', async () => {
    h.getMetadata.mockResolvedValue([{ updated: new Date(Date.now() - 5 * DAY).toISOString() }]);
    await refreshGeoDatabases();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('downloads and uploads files older than 30 days', async () => {
    h.getMetadata.mockResolvedValue([{ updated: new Date(Date.now() - 40 * DAY).toISOString() }]);
    const archive = gzipSync(Buffer.concat([tar('x/GeoLite2.mmdb', Buffer.from('DB')), Buffer.alloc(1024)]));
    h.fetch.mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) });
    await refreshGeoDatabases();
    expect(h.fetch).toHaveBeenCalledTimes(3);
    expect(String(h.fetch.mock.calls[2][0])).toContain('GeoLite2-City/download?suffix=tar.gz');
    expect(h.file).toHaveBeenCalledWith(GEO_CITY_PATH);
    const [url, init] = h.fetch.mock.calls[0];
    expect(String(url)).toContain('GeoLite2-Country/download?suffix=tar.gz');
    expect(init.headers.Authorization).toBe('Basic ' + Buffer.from('MAXMIND_ACCOUNT_ID-value:MAXMIND_LICENSE_KEY-value').toString('base64'));
    expect(h.save).toHaveBeenCalledTimes(3);
    expect(h.save.mock.calls[0][0].toString()).toBe('DB');
  });

  it('does not upload an invalid mmdb', async () => {
    h.getMetadata.mockResolvedValue([{ updated: new Date(Date.now() - 40 * DAY).toISOString() }]);
    h.openBuffer.mockImplementation(() => { throw new Error('invalid database'); });
    const archive = gzipSync(Buffer.concat([tar('x/GeoLite2.mmdb', Buffer.from('BROKEN')), Buffer.alloc(1024)]));
    h.fetch.mockResolvedValue({ ok: true, status: 200, arrayBuffer: async () => archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) });
    await expect(refreshGeoDatabases()).rejects.toThrow();
    expect(h.save).not.toHaveBeenCalled();
  });

  it('refreshes a missing file', async () => {
    h.getMetadata.mockRejectedValue(Object.assign(new Error('not found'), { code: 404 }));
    h.fetch.mockResolvedValue({ ok: false, status: 401 });
    await expect(refreshGeoDatabases()).rejects.toThrow();
    expect(h.fetch).toHaveBeenCalledTimes(3);
  });
});
