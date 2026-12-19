import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFieldValue, FakeFirestore } from '../security/testing/firestore-fake';
import type { RaiseEventInput } from '../security/events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: (await import('../security/testing/firestore-fake')).FakeFieldValue,
}));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));
const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('../security/raise-and-notify', () => ({ raiseAndNotify: raiseMock.raise }));
const store = vi.hoisted(() => ({ read: vi.fn(), file: vi.fn(), bucket: vi.fn(), ranges: [] as unknown[], streams: [] as { destroyed: boolean; emit: (name: string, e: Error) => boolean }[] }));
vi.mock('firebase-admin/storage', async () => {
  const { PassThrough } = await import('node:stream');
  return {
    getStorage: () => ({
      bucket: (b?: string) => ({
        name: b ?? 'proj.appspot.com',
        file: (n: string) => {
          store.file(n); store.bucket(b);
          return {
            createReadStream: (range: unknown) => {
              store.ranges.push(range);
              const s = new PassThrough();
              store.streams.push(s);
              (store.read() as Promise<Buffer>).then((buf) => { s.end(buf); }, (e: unknown) => { s.destroy(e as Error); });
              return s;
            },
          };
        },
      }),
    }),
  };
});

import { resetCanaries } from '../security/canaries';
import {
  checkStoredObject, countStorageDelete, EXEMPT_STORAGE_PREFIXES, handleSecurityDeleted, handleSecurityFinalized, isExemptStoragePath,
} from './security-storage';

const FieldValueKeep = FakeFieldValue;
void FieldValueKeep;
const BUCKET = 'proj.appspot.com';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(12).fill(1)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(8).fill(1)]);
const RANDOM = Buffer.from([0x9c, 0x1f, 0xe3, 0x55, 0x07, 0xa1, 0xbb, 0x42, 0x10, 0x99, 0xc3, 0x6e, 0x2d, 0x84, 0x71, 0xf0]);
const TEXT = Buffer.from('Dies ist kein Bild, aber lang genug');
let db: FakeFirestore;

const raised = (): RaiseEventInput[] => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
const locks = (): unknown[] => raiseMock.raise.mock.calls.map((c) => (c[1] as { autoLock?: boolean }).autoLock);
const activities = (): SecurityActivityModel[] =>
  db.ids(SecurityActivityCollection).map((id) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel);
const obj = (o: Record<string, unknown> = {}) =>
  ({ bucket: BUCKET, name: 'tenant/scs/document/a.jpg', contentType: 'image/jpeg', size: 1000, generation: 1, metageneration: 1, ...o });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.stubEnv('SECURITY_CANARIES', '{"docs":[],"objects":["tenant/scs/document/decoy.pdf"]}');
  resetCanaries();
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  store.read.mockReset().mockResolvedValue(JPEG);
  store.ranges.length = 0;
  store.streams.length = 0;
  store.file.mockReset();
  store.bucket.mockReset();
  for (const f of Object.values(log)) f.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('exempt prefixes', () => {
  it('every entry has a reason, and renderings and abandoned bill scans are exempt', () => {
    expect(EXEMPT_STORAGE_PREFIXES.length).toBeGreaterThan(0);
    for (const e of EXEMPT_STORAGE_PREFIXES) expect(e.reason.length).toBeGreaterThan(20);
    expect(isExemptStoragePath('tenant/scs/document/renderings/k1.mp4')).toBe(true);
    expect(isExemptStoragePath('tenant/scs/ocr/bill/x.pdf')).toBe(true);
    expect(isExemptStoragePath('tenant/scs/document/a.pdf')).toBe(false);
    expect(isExemptStoragePath('tenant/scs/ocr/expense/e1/a.pdf')).toBe(false);
  });

  it('renderings are anchored to the real album and document paths', () => {
    expect(isExemptStoragePath('tenant/scs/section/s1/album/renderings/k1.jpg')).toBe(true);
    expect(isExemptStoragePath('tenant/scs/folder/f1/album/sub/renderings/k1.mp4')).toBe(true);
    expect(isExemptStoragePath('tenant/scs/other/renderings/x.pdf')).toBe(false);
    expect(isExemptStoragePath('renderings/x.pdf')).toBe(false);
    expect(isExemptStoragePath('tenant/scs/document/renderings/a/b.mp4')).toBe(false);
    expect(isExemptStoragePath('tenant/scs/document/x.pdf/renderings')).toBe(false);
  });
});

describe('reading the head', () => {
  it('an error of the stream after the read ended does not end the process', async () => {
    await checkStoredObject(obj());
    expect(() => store.streams[0].emit('error', new Error('late'))).not.toThrow();
  });
});

describe('W2: deletes per bucket', () => {
  const del = async (n: number, name = (i: number) => `tenant/scs/document/f${i}.pdf`): Promise<void> => {
    for (let i = 0; i < n; i++) await countStorageDelete(BUCKET, name(i), new Date('2026-12-18T10:15:00Z'));
  };

  it('99 deletes raise nothing, the 100th raises one W2 for the bucket, no lock', async () => {
    await del(99);
    expect(raised()).toHaveLength(0);
    await del(1, () => 'tenant/scs/document/last.pdf');
    expect(raised()).toMatchObject([{ type: 'ransomware', subject: `massOverwrite:${BUCKET}`, rules: ['massOverwrite'], score: 70, count: 100 }]);
    expect(raised()[0].fields?.details).not.toHaveProperty('count');
    expect(activities()[0].details).toMatchObject({ count: '100' });
    expect(locks()).toEqual([false]);
    expect(JSON.stringify([raised(), activities()])).not.toContain('f1.pdf');
  });

  it('exempt prefixes count nothing', async () => {
    await del(150, (i) => `tenant/scs/document/renderings/k${i}.mp4`);
    await del(150, (i) => `tenant/scs/ocr/bill/b${i}.pdf`);
    expect(raised()).toHaveLength(0);
  });

  it('raises again at 200 only', async () => {
    await del(199);
    expect(raised()).toHaveLength(1);
    await del(1);
    expect(raised()).toHaveLength(2);
  });

  it('a failing counter is logged and never throws', async () => {
    dbRef.current = { collection: () => { throw new Error('down'); } };
    await expect(countStorageDelete(BUCKET, 'tenant/scs/document/a.pdf')).resolves.toBeUndefined();
    expect(log.error).toHaveBeenCalled();
  });
});

describe('W3: content and names', () => {
  const AT = new Date('2026-12-18T10:15:00Z');
  const bad = async (n: number, o: Record<string, unknown> = {}): Promise<void> => {
    store.read.mockResolvedValue(RANDOM);
    for (let i = 0; i < n; i++) await checkStoredObject(obj({ name: `tenant/scs/document/geheim-${i}.jpg`, at: AT, ...o }));
  };

  it('4 mismatches raise nothing, the 5th raises one event for the bucket, without any file name', async () => {
    await bad(4);
    expect(raised()).toHaveLength(0);
    await bad(1, { name: 'tenant/scs/document/geheim-liste.jpg' });
    expect(raised()).toMatchObject([{ type: 'ransomware', subject: `encryptedContent:${BUCKET}`, rules: ['encryptedContent'], score: 90, count: 5 }]);
    expect(locks()).toEqual([false]);
    expect(activities()).toHaveLength(1);
    expect(activities()[0].details).toMatchObject({ count: '5', reason: 'magic' });
    expect(JSON.stringify([raised(), activities(), log.info.mock.calls, log.warn.mock.calls])).not.toContain('geheim');
    expect(store.ranges[0]).toEqual({ start: 0, end: 15 });
  });

  it('50 mismatches raise at 5, 10, 20 and 40 only, all for one subject, the event carries no details.count', async () => {
    await bad(50);
    expect(raised().map((r) => r.count)).toEqual([5, 10, 20, 40]);
    expect(new Set(raised().map((r) => r.subject))).toEqual(new Set([`encryptedContent:${BUCKET}`]));
    for (const r of raised()) expect(r.fields?.details).not.toHaveProperty('count');
  });

  it('a real JPEG, HEIC, WebP or PNG under image/jpeg counts nothing', async () => {
    const heic = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 1, 1, 1, 1, 1, 1, 1, 1]);
    for (const head of [JPEG, heic, PNG, Buffer.from('RIFF\0\0\0\0WEBPVP8 ')]) {
      store.read.mockResolvedValue(head);
      for (let i = 0; i < 6; i++) await checkStoredObject(obj({ name: `photo${i}.JPG`, at: AT }));
    }
    expect(raised()).toHaveLength(0);
  });

  it('a PDF that is text counts', async () => {
    store.read.mockResolvedValue(TEXT);
    for (let i = 0; i < 5; i++) await checkStoredObject(obj({ name: `a${i}.pdf`, contentType: 'application/pdf', at: AT }));
    expect(raised()).toHaveLength(1);
  });

  it.each(['HOW_TO_RECOVER.txt', 'tenant/x/README_DECRYPT.html', 'a/b.locked', 'my_RANSOM_note.txt'])('%s raises at once without a read', async (name) => {
    await checkStoredObject(obj({ name, contentType: 'text/plain', at: AT }));
    expect(raised()).toMatchObject([{ rules: ['encryptedContent'], subject: `encryptedContent:${BUCKET}` }]);
    expect(store.read).not.toHaveBeenCalled();
    expect(JSON.stringify([raised(), activities()])).not.toContain(name);
    expect(activities()[0].details).toMatchObject({ reason: 'name' });
  });

  it('100 ransom-named files in one window raise one event, the next window raises again', async () => {
    for (let i = 0; i < 100; i++) await checkStoredObject(obj({ name: `f${i}.locked`, contentType: 'text/plain', at: AT }));
    expect(raised()).toHaveLength(1);
    await checkStoredObject(obj({ name: 'x.locked', contentType: 'text/plain', at: new Date('2026-12-18T10:25:00Z') }));
    expect(raised()).toHaveLength(2);
  });

  it('a name that merely contains «ransom» is no finding', async () => {
    for (const name of ['Ransomware-Schulung.pdf', 'Anleitung.pdf', 'readme.txt']) await checkStoredObject(obj({ name, contentType: 'text/plain' }));
    expect(raised()).toHaveLength(0);
  });

  it('other types, zip and plain text are not read', async () => {
    for (const contentType of ['text/plain', 'application/zip', 'video/mp4', undefined]) await checkStoredObject(obj({ contentType }));
    expect(store.read).not.toHaveBeenCalled();
    expect(raised()).toHaveLength(0);
  });

  it('an object under 16 bytes is not read', async () => {
    await checkStoredObject(obj({ size: 15 }));
    await checkStoredObject(obj({ size: 0 }));
    expect(store.read).not.toHaveBeenCalled();
  });

  it('a failed or empty read is skipped without a finding, one attempt each', async () => {
    store.read.mockRejectedValueOnce(new Error('denied for geheim'));
    await expect(checkStoredObject(obj())).resolves.toBeUndefined();
    store.read.mockResolvedValueOnce(Buffer.alloc(0));
    await checkStoredObject(obj());
    expect(raised()).toHaveLength(0);
    expect(store.read).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('geheim');
  });

  it('a slow read is abandoned after the timeout and its stream destroyed', async () => {
    vi.useFakeTimers();
    try {
      store.read.mockReturnValue(new Promise(() => undefined));
      const done = checkStoredObject(obj());
      await vi.advanceTimersByTimeAsync(5001);
      await done;
      expect(store.streams[0].destroyed).toBe(true);
      expect(raised()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a redelivery of the raising object does not raise again (the step is claimed)', async () => {
    await bad(5);
    await bad(1);
    expect(raised()).toHaveLength(1);
    expect(activities()).toHaveLength(1);
  });
});

describe('W9: decoy object', () => {
  const decoy = 'tenant/scs/document/decoy.pdf';

  it('finalized and deleted raise at once with the lock, without the name', async () => {
    await checkStoredObject(obj({ name: decoy, contentType: 'application/pdf' }));
    await countStorageDelete(BUCKET, decoy);
    expect(raised()).toMatchObject([{ rules: ['canary'], score: 100, subject: `canary:${BUCKET}` }, { rules: ['canary'] }]);
    expect(locks()).toEqual([true, true]);
    expect(JSON.stringify([raised(), activities()])).not.toContain('decoy');
    expect(new Set(raised().map((r) => r.activityKey)).size).toBe(2);
  });

  it('a same-named object in another bucket is not the decoy', async () => {
    await checkStoredObject(obj({ bucket: 'other-bucket', name: decoy, contentType: 'application/pdf' }));
    await countStorageDelete('other-bucket', decoy);
    expect(raised()).toHaveLength(0);
  });

  it('does not lock inside a deploy window', async () => {
    db.seed('security-counters/deployWindow', { kind: 'maintenance', from: '2026-12-18T10:00:00.000Z', until: '2026-12-18T10:30:00.000Z' });
    await countStorageDelete(BUCKET, decoy, new Date('2026-12-18T10:15:00Z'));
    expect(locks()).toEqual([false]);
  });

  it('raises even for an exempt prefix and counts no W2', async () => {
    vi.stubEnv('SECURITY_CANARIES', '{"objects":["tenant/scs/document/renderings/decoy.mp4"]}');
    resetCanaries();
    await countStorageDelete(BUCKET, 'tenant/scs/document/renderings/decoy.mp4');
    expect(raised()).toHaveLength(1);
  });
});

describe('trigger adapters', () => {
  it('map the event and never throw on a malformed one', async () => {
    await expect(handleSecurityFinalized({ data: {} } as never)).resolves.toBeUndefined();
    await expect(handleSecurityDeleted({ data: undefined } as never)).resolves.toBeUndefined();
    await handleSecurityDeleted({ data: { bucket: BUCKET, name: 'tenant/scs/document/decoy.pdf' }, time: '2026-12-18T10:15:00Z' } as never);
    expect(raised()).toHaveLength(1);
    await handleSecurityFinalized({ data: { bucket: BUCKET, name: 'a.locked', contentType: 'text/plain', size: '1000', generation: '7', metageneration: '1' } } as never);
    expect(raised()).toHaveLength(2);
  });
});
