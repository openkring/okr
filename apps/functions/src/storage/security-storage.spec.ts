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
const store = vi.hoisted(() => ({ download: vi.fn(), file: vi.fn(), bucket: vi.fn() }));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: (b: string) => { store.bucket(b); return { file: (n: string) => { store.file(n); return { download: store.download }; } }; } }),
}));

import { resetCanaries } from '../security/canaries';
import {
  checkStoredObject, countStorageDelete, EXEMPT_STORAGE_PREFIXES, handleSecurityDeleted, handleSecurityFinalized, isExemptStoragePath,
} from './security-storage';

const FieldValueKeep = FakeFieldValue;
void FieldValueKeep;
const BUCKET = 'proj.appspot.com';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(12).fill(1)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(8).fill(1)]);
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
  store.download.mockReset().mockResolvedValue([JPEG]);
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
  it('a PNG uploaded as image/jpeg raises, without the file name', async () => {
    store.download.mockResolvedValue([PNG]);
    await checkStoredObject(obj({ name: 'tenant/scs/document/geheim-liste.jpg' }));
    expect(raised()).toMatchObject([{ type: 'ransomware', rules: ['encryptedContent'], score: 90 }]);
    expect(locks()).toEqual([false]);
    expect(JSON.stringify([raised(), activities(), log.info.mock.calls, log.warn.mock.calls])).not.toContain('geheim-liste');
    expect(store.download).toHaveBeenCalledWith(expect.objectContaining({ start: 0, end: 15 }));
  });

  it('a real JPEG with an uppercase name raises nothing', async () => {
    await checkStoredObject(obj({ name: 'tenant/scs/document/photo.JPG' }));
    expect(raised()).toHaveLength(0);
  });

  it('a PDF that is text raises', async () => {
    store.download.mockResolvedValue([TEXT]);
    await checkStoredObject(obj({ name: 'a.pdf', contentType: 'application/pdf' }));
    expect(raised()).toHaveLength(1);
  });

  it.each(['HOW_TO_RECOVER.txt', 'tenant/x/README_DECRYPT.html', 'a/b.locked', 'my_RANSOM_note.txt'])('%s raises without a read', async (name) => {
    await checkStoredObject(obj({ name, contentType: 'text/plain' }));
    expect(raised()).toHaveLength(1);
    expect(store.download).not.toHaveBeenCalled();
  });

  it('other types, zip and plain text are not read', async () => {
    for (const contentType of ['text/plain', 'application/zip', 'video/mp4', undefined]) await checkStoredObject(obj({ contentType }));
    expect(store.download).not.toHaveBeenCalled();
    expect(raised()).toHaveLength(0);
  });

  it('an object under 16 bytes is not read', async () => {
    await checkStoredObject(obj({ size: 15 }));
    await checkStoredObject(obj({ size: 0 }));
    expect(store.download).not.toHaveBeenCalled();
  });

  it('a failed, empty or slow read is skipped without a finding', async () => {
    store.download.mockRejectedValueOnce(new Error('denied for geheim'));
    await expect(checkStoredObject(obj())).resolves.toBeUndefined();
    store.download.mockResolvedValueOnce([Buffer.alloc(0)]);
    await checkStoredObject(obj());
    expect(raised()).toHaveLength(0);
    expect(store.download).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalled();
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('geheim');
  });

  it('one attempt only', async () => {
    store.download.mockRejectedValue(new Error('x'));
    await checkStoredObject(obj());
    expect(store.download).toHaveBeenCalledTimes(1);
  });

  it('a redelivery lands on the same activity', async () => {
    store.download.mockResolvedValue([PNG]);
    await checkStoredObject(obj());
    await checkStoredObject(obj());
    expect(new Set(raised().map((r) => r.activityKey)).size).toBe(1);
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
    store.download.mockResolvedValue([PNG]);
    await handleSecurityFinalized({ data: { bucket: BUCKET, name: 'a.jpg', contentType: 'image/jpeg', size: '1000', generation: '7', metageneration: '1' } } as never);
    expect(raised()).toHaveLength(2);
  });
});
