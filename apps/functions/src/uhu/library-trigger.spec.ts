import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => 'tok' }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));
const deleted = vi.hoisted(() => [] as string[]);
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({ file: (path: string) => ({ delete: async (opts: unknown) => { expect(opts).toEqual({ ignoreNotFound: true }); deleted.push(path); } }) }),
}));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleUhuLibraryWritten, uhuVideoToDelete } from './library-trigger';

const snap = (data?: Record<string, unknown>) => ({ exists: data !== undefined, data: () => data });
const write = (before: string | undefined, after: string | undefined) => handleUhuLibraryWritten({
  params: { id: 'e1' },
  data: { before: snap(before ? { state: before, title: 'T' } : undefined), after: snap(after ? { state: after, title: 'T' } : undefined) },
} as never);

describe('onUhuLibraryWritten', () => {
  let store: Store;
  beforeEach(() => {
    store = {
      'users/op': { tenants: ['bka'], roles: { admin: true }, personKey: 'opP' },
      'users/m1': { tenants: ['scs'], roles: { uhuModerator: true }, personKey: 'm1P' },
      'users/m2': { tenants: ['kring'], roles: { uhuModerator: true }, personKey: 'm2P' },
      'users/adm': { tenants: ['scs'], roles: { admin: true }, personKey: 'admP' },
    };
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
    deleted.length = 0;
  });

  it.each([['draft'], [undefined]])('pushes every moderator on a transition from %s into review, per tenant of the recipient', async (before) => {
    await write(before, 'review');
    const calls = vi.mocked(pushToPersons).mock.calls;
    const byTenant = Object.fromEntries(calls.map((c) => [c[1].tenantId, c[0]]));
    expect(byTenant).toEqual({ bka: ['opP'], scs: ['m1P'], kring: ['m2P'] });
    expect(calls[0][1]).toMatchObject({ type: 'uhu', title: 'Neuer Beitrag zur Prüfung', url: '/private/uhu/moderation' });
  });

  it('does nothing when the entry stays in review, leaves it, or is deleted', async () => {
    await write('review', 'review');
    await write('review', 'published');
    await write('published', undefined);
    await write('draft', 'draft');
    expect(pushToPersons).not.toHaveBeenCalled();
  });

  it('never throws when a push fails', async () => {
    vi.mocked(pushToPersons).mockRejectedValue(new Error('fcm down'));
    await expect(write('draft', 'review')).resolves.toBeUndefined();
  });

  describe('uploaded video', () => {
    const OLD = 'uhu/library/e1/0f8fad5b-d9cb-469f-a165-70867728950e.mp4';
    const NEW = 'uhu/library/e1/1b4e28ba-2fa1-11d2-883f-0016d3cca427.webm';
    const doc = (extra: Record<string, unknown> = {}) => ({ state: 'published', isArchived: false, videoDocumentKey: OLD, ...extra });
    const change = (before?: Record<string, unknown>, after?: Record<string, unknown>) =>
      handleUhuLibraryWritten({ params: { id: 'e1' }, data: { before: snap(before), after: snap(after) } } as never);

    it('deletes the old file on replace', async () => {
      await change(doc(), doc({ videoDocumentKey: NEW }));
      await change(doc({ videoDocumentKey: NEW }), doc({ videoDocumentKey: '', videoUrl: 'https://youtu.be/x' }));
      expect(deleted).toEqual([OLD, NEW]);
    });

    it('deletes on archive', async () => {
      await change(doc(), doc({ isArchived: true }));
      await change(doc({ state: 'hidden' }), doc({ state: 'hidden', isArchived: true }));
      expect(deleted).toEqual([OLD, OLD]);
    });

    it('deletes when the doc is deleted', async () => {
      await change(doc(), undefined);
      expect(deleted).toEqual([OLD]);
    });

    it('keeps the file when hidden', async () => {
      await change(doc(), doc({ state: 'hidden' }));
      await change(doc({ state: 'draft' }), doc({ state: 'review' }));
      await change(undefined, doc());
      expect(deleted).toEqual([]);
      expect(uhuVideoToDelete('e1', doc(), doc({ state: 'hidden' }))).toBeUndefined();
    });

    it('never deletes a path outside uhu/library/<id>/', async () => {
      for (const path of ['uhu/library/e2/0f8fad5b-d9cb-469f-a165-70867728950e.mp4', 'tenant/scs/private/a.mp4', 'uhu/library/e1/../e2/a.mp4', 'uhu/library/e1/x.mp4']) {
        await change(doc({ videoDocumentKey: path }), undefined);
      }
      expect(deleted).toEqual([]);
    });

    it('deletes the old file and still pushes on a transition into review', async () => {
      await change(doc({ state: 'draft' }), doc({ state: 'review', videoDocumentKey: NEW }));
      expect(deleted).toEqual([OLD]);
      expect(pushToPersons).toHaveBeenCalled();
    });
  });
});
