import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => `secret-${name}` }) }));
const bucket = vi.hoisted(() => ({
  objects: new Set<string>(),
  signed: [] as { path: string; opts: Record<string, unknown> }[],
}));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    file: (path: string) => ({
      getSignedUrl: async (opts: Record<string, unknown>) => { bucket.signed.push({ path, opts }); return [`https://put.example/${path}`]; },
      exists: async () => [bucket.objects.has(path)],
    }),
  }),
}));

import { getFirestore } from 'firebase-admin/firestore';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handlePrepareUhuEntryVideoUpload, handleSignUhuEntryVideo } from './entry-video';

const VIDEO = 'uhu/library/e1/0f8fad5b-d9cb-469f-a165-70867728950e.mp4';
const entry = (extra: Record<string, unknown> = {}) => ({
  tenants: ['uhu'], isArchived: false, kind: 'video', title: 'Serie anlegen', authorPersonKey: 'authP', authorName: 'Anna A.',
  state: 'draft', videoUrl: '', videoDocumentKey: '', ...extra,
});
const seed = (): Store => ({
  'users/author': { tenants: ['p13'], personKey: 'authP' },
  'users/other': { tenants: ['scs'], personKey: 'otherP' },
  'users/reader': { tenants: ['scs'], personKey: 'readP' },
  'users/offReader': { tenants: ['cms1'], personKey: 'offP' },
  'users/mod': { tenants: ['scs'], roles: { uhuModerator: true }, personKey: 'modP' },
  'app-config/p13': {},
  'app-config/scs': { enabledFeatures: ['uhu', 'cms'] },
  'app-config/cms1': { enabledFeatures: ['cms'] },
  'uhu-helpers/authP': { tenants: ['uhu'], level: '1ls', personKey: 'authP', isArchived: false },
  'uhu-helpers/otherP': { tenants: ['uhu'], level: '1ls', personKey: 'otherP', isArchived: false },
  'uhu-library/e1': entry(),
});

async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code, message: (e as Error).message }; }
  throw new Error('expected a refusal');
}

describe('UHU entry videos', () => {
  let store: Store;
  beforeEach(() => {
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    bucket.objects.clear();
    bucket.signed.length = 0;
  });

  describe('prepareUhuEntryVideoUpload', () => {
    const prepare = (uid: string, data: Record<string, unknown> = { key: 'e1', fileName: 'Anleitung.MOV', size: 1000 }) =>
      handlePrepareUhuEntryVideoUpload({ auth: { uid }, data } as never);

    it('issues a signed PUT for the author', async () => {
      const r = await prepare('author');
      expect(r.contentType).toBe('video/quicktime');
      expect(r.maxBytes).toBe(209715200);
      expect(r.uploadUrl).toBe(`https://put.example/${r.path}`);
      expect(bucket.signed).toHaveLength(1);
      expect(bucket.signed[0].opts).toMatchObject({
        version: 'v4', action: 'write', contentType: 'video/quicktime',
        extensionHeaders: { 'x-goog-content-length-range': '0,209715200', 'x-goog-if-generation-match': '0' },
      });
      expect(Number(bucket.signed[0].opts['expires']) - Date.now()).toBeLessThanOrEqual(15 * 60 * 1000);
      expect(store['uhu-library/e1']['videoDocumentKey']).toBe(''); // no Firestore write
    });

    it('the path is uhu/library/<key>/<uuid>.<ext> and new per call', async () => {
      const a = await prepare('author');
      const b = await prepare('author', { key: 'e1', fileName: 'clip.webm', size: 5 });
      expect(a.path).toMatch(/^uhu\/library\/e1\/[0-9a-f-]{36}\.mov$/);
      expect(b.path).toMatch(/^uhu\/library\/e1\/[0-9a-f-]{36}\.webm$/);
      expect(a.path).not.toBe(b.path);
    });

    it('refuses another author', async () => {
      expect((await refusal(prepare('other'))).code).toBe('permission-denied');
      expect(bucket.signed).toHaveLength(0);
    });

    it('refuses hidden and archived', async () => {
      store['uhu-library/e1'] = entry({ state: 'hidden' });
      expect((await refusal(prepare('author'))).code).toBe('permission-denied');
      store['uhu-library/e1'] = entry({ isArchived: true });
      expect((await refusal(prepare('author'))).code).toBe('permission-denied');
      expect(bucket.signed).toHaveLength(0);
    });

    it('refuses an author without a 1LS profile', async () => {
      delete store['uhu-helpers/authP'];
      expect((await refusal(prepare('author'))).code).toBe('permission-denied');
      store['uhu-helpers/authP'] = { tenants: ['uhu'], level: '1ls', personKey: 'authP', isArchived: true };
      expect((await refusal(prepare('author'))).code).toBe('permission-denied');
      expect(bucket.signed).toHaveLength(0);
    });

    it('refuses .avi and 209715201 bytes', async () => {
      expect(await refusal(prepare('author', { key: 'e1', fileName: 'clip.avi', size: 10 }))).toMatchObject({ code: 'invalid-argument', message: 'videoType' });
      expect(await refusal(prepare('author', { key: 'e1', fileName: 'clip.mp4', size: 209715201 }))).toMatchObject({ code: 'invalid-argument', message: 'videoSize' });
      expect(await prepare('author', { key: 'e1', fileName: 'clip.mp4', size: 209715200 })).toMatchObject({ contentType: 'video/mp4' });
    });

    it('not-found for a missing entry', async () => {
      expect((await refusal(prepare('author', { key: 'nope', fileName: 'clip.mp4', size: 1 }))).code).toBe('not-found');
    });
  });

  describe('signUhuEntryVideo', () => {
    const sign = (uid: string, key = 'e1') => handleSignUhuEntryVideo({ auth: { uid }, data: { key } } as never);
    const withVideo = (extra: Record<string, unknown> = {}) => {
      store['uhu-library/e1'] = entry({ videoDocumentKey: VIDEO, ...extra });
      bucket.objects.add(VIDEO);
    };

    it('signs a published entry for a UHU reader', async () => {
      withVideo({ state: 'published' });
      const r = await sign('reader');
      const exp = Math.floor(r.expires / 1000);
      expect(r.expires).toBeGreaterThan(Date.now() + 3600 * 1000 - 1);
      const query = `fm=mp4&h=720&fit=max&expires=${exp}`;
      const s = createHash('md5').update(`secret-IMGIX_PRIVATE_TOKEN/${VIDEO}?${query}`).digest('hex');
      expect(r.url).toBe(`https://bkaiser-private.imgix.net/${VIDEO}?${query}&s=${s}`);
      expect(r.posterUrl).toContain('video-thumbnail-time=2&fm=jpg&w=600');
    });

    it('refuses a club with UHU off', async () => {
      withVideo({ state: 'published' });
      expect((await refusal(sign('offReader'))).code).toBe('permission-denied');
    });

    it('signs a draft for the author and moderators only', async () => {
      for (const state of ['draft', 'review']) {
        withVideo({ state });
        expect((await sign('author')).url).toContain(VIDEO);
        expect((await sign('mod')).url).toContain(VIDEO);
        expect((await refusal(sign('reader'))).code).toBe('permission-denied');
      }
    });

    it('refuses hidden to the author', async () => {
      withVideo({ state: 'hidden' });
      expect((await refusal(sign('author'))).code).toBe('permission-denied');
      expect((await refusal(sign('reader'))).code).toBe('permission-denied');
      expect((await sign('mod')).url).toContain(VIDEO);
    });

    it('refuses a path outside the entry folder', async () => {
      for (const path of ['uhu/library/e2/0f8fad5b-d9cb-469f-a165-70867728950e.mp4', 'tenant/scs/invoices/x.mp4', 'uhu/library/e1/../e2/a.mp4']) {
        store['uhu-library/e1'] = entry({ state: 'published', videoDocumentKey: path });
        bucket.objects.add(path);
        expect((await refusal(sign('mod'))).code).toBe('not-found');
      }
    });

    it('not-found when the object is missing', async () => {
      store['uhu-library/e1'] = entry({ state: 'published', videoDocumentKey: VIDEO });
      expect((await refusal(sign('reader'))).code).toBe('not-found');
      store['uhu-library/e1'] = entry({ state: 'published', videoDocumentKey: '' });
      expect((await refusal(sign('reader'))).code).toBe('not-found');
      expect((await refusal(sign('reader', 'nope'))).code).toBe('not-found');
    });
  });
});
