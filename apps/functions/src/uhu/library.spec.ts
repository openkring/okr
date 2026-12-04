import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({
  getFirestore: vi.fn(),
  FieldValue: { increment: (operand: number) => ({ methodName: 'FieldValue.increment', operand }) },
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ name, value: () => `secret-${name}` }) }));
vi.mock('../srv/push', () => ({ pushToPersons: vi.fn(async () => ({ recipients: 1, sent: 1, failed: 0 })) }));

import { getFirestore } from 'firebase-admin/firestore';
import { pushToPersons } from '../srv/push';
import { fakeDb, type Store } from '../credit/testing/credit-fake-db';
import { handleGetUhuEntryState, handleRateUhuEntry, handleThankUhuEntry } from './library';

const SECRET = 'secret-UHU_RATING_SECRET';
const sha = (s: string) => createHash('sha256').update(s + SECRET).digest('hex');
const entry = {
  tenants: ['uhu'], isArchived: false, kind: 'guide', title: 'Serie anlegen', topicKeys: ['calendar', 'events'],
  authorPersonKey: 'authP', authorName: 'Anna A.', state: 'published', thanksCount: 1, ratingCount: 0, ratingSum: 0,
};
const seed = (): Store => ({
  'users/reader': { tenants: ['scs'], personKey: 'readP' },
  'users/author': { tenants: ['p13'], personKey: 'authP' },
  'app-config/scs': {},
  'app-config/p13': {},
  'uhu-library/e1': { ...entry },
});
const rate = (uid: string, data: Record<string, unknown> = { key: 'e1', stars: 4, text: 'Gut erklärt' }) =>
  handleRateUhuEntry({ auth: { uid }, data } as never);
const thank = (uid: string, note = 'Merci') => handleThankUhuEntry({ auth: { uid }, data: { key: 'e1', note } } as never);
const state = (uid: string) => handleGetUhuEntryState({ auth: { uid }, data: { key: 'e1' } } as never);

async function refusal(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try { await p; } catch (e) { return { code: (e as { code: string }).code, message: (e as Error).message }; }
  throw new Error('expected a refusal');
}

describe('UHU library callables', () => {
  let store: Store;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));
    store = seed();
    vi.mocked(getFirestore).mockReturnValue(fakeDb(store));
    vi.mocked(pushToPersons).mockClear();
  });
  afterEach(() => vi.useRealTimers());
  const queue = () => Object.entries(store).filter(([p]) => p.startsWith('uhu-rating-queue/'));
  const markers = () => Object.keys(store).filter((p) => p.startsWith('uhu-rated/'));

  describe('rateUhuEntry', () => {
    it('writes an empty marker and one queue item; the queue item has no reader key', async () => {
      expect(await rate('reader')).toEqual({ ok: true });
      expect(store[`uhu-rated/${sha('entry-rate:e1:readP')}`]).toEqual({});
      expect(queue()).toHaveLength(1);
      const item = queue()[0][1];
      expect(item).toEqual({ entryKey: 'e1', stars: 4, text: 'Gut erklärt', topicKey: 'calendar', month: '2026-12', queuedAt: '20261215' });
      expect(JSON.stringify(item)).not.toContain('readP');
      expect(JSON.stringify(item)).not.toContain('reader');
      expect(store['uhu-library/e1']).toMatchObject({ ratingCount: 0, ratingSum: 0 }); // the nightly job moves them
    });

    it('refuses a second rating', async () => {
      await rate('reader');
      expect(await refusal(rate('reader'))).toMatchObject({ code: 'failed-precondition', message: 'alreadyRated' });
      expect(queue()).toHaveLength(1);
    });

    it('refuses the author', async () => {
      expect(await refusal(rate('author'))).toMatchObject({ code: 'permission-denied', message: 'ownEntry' });
      expect(queue()).toHaveLength(0);
      expect(markers()).toHaveLength(0);
    });

    it('refuses a draft or hidden entry, an archived and a missing one', async () => {
      for (const patch of [{ state: 'draft' }, { state: 'hidden' }, { isArchived: true }]) {
        store['uhu-library/e1'] = { ...entry, ...patch };
        expect(await refusal(rate('reader')), JSON.stringify(patch)).toMatchObject({ code: 'failed-precondition', message: 'notPublished' });
      }
      delete store['uhu-library/e1'];
      expect(await refusal(rate('reader'))).toMatchObject({ code: 'not-found' });
      expect(queue()).toHaveLength(0);
      expect(markers()).toHaveLength(0);
    });

    it('refuses invalid stars', async () => {
      expect(await refusal(rate('reader', { key: 'e1', stars: 0, text: '' }))).toMatchObject({ code: 'invalid-argument' });
    });
  });

  describe('thankUhuEntry', () => {
    it('increments thanksCount once, writes a thanks marker and pushes the author', async () => {
      expect(await thank('reader')).toEqual({ ok: true });
      expect(store['uhu-library/e1']['thanksCount']).toBe(2);
      expect(store[`uhu-rated/${sha('entry-thanks:e1:readP')}`]).toEqual({});
      const [keys, payload] = vi.mocked(pushToPersons).mock.calls[0];
      expect(keys).toEqual(['authP']);
      expect(payload).toMatchObject({ title: 'Danke für deinen Beitrag', tenantId: 'p13', url: '/private/uhu/library/e1' });
      expect(payload.body).toContain('Merci');
    });

    it('refuses a second thanks', async () => {
      await thank('reader');
      expect(await refusal(thank('reader'))).toMatchObject({ code: 'failed-precondition', message: 'alreadyThanked' });
      expect(store['uhu-library/e1']['thanksCount']).toBe(2);
    });

    it('refuses the author', async () => {
      expect(await refusal(thank('author'))).toMatchObject({ code: 'permission-denied', message: 'ownEntry' });
      expect(store['uhu-library/e1']['thanksCount']).toBe(1);
    });

    it('refuses a draft or hidden entry', async () => {
      for (const s of ['draft', 'hidden']) {
        store['uhu-library/e1'] = { ...entry, state: s };
        expect(await refusal(thank('reader'))).toMatchObject({ code: 'failed-precondition', message: 'notPublished' });
      }
      expect(store['uhu-library/e1']['thanksCount']).toBe(1);
      expect(pushToPersons).not.toHaveBeenCalled();
    });

    it('thanks and rating use distinct markers', async () => {
      await thank('reader');
      expect(await rate('reader')).toEqual({ ok: true });
      expect(markers()).toHaveLength(2);
    });

    it('refuses a note over 200 characters', async () => {
      expect(await refusal(thank('reader', 'x'.repeat(201)))).toMatchObject({ code: 'invalid-argument' });
    });
  });

  describe('getUhuEntryState', () => {
    it('tells the caller whether they rated and thanked', async () => {
      expect(await state('reader')).toEqual({ isRated: false, isThanked: false });
      await thank('reader');
      expect(await state('reader')).toEqual({ isRated: false, isThanked: true });
      await rate('reader');
      expect(await state('reader')).toEqual({ isRated: true, isThanked: true });
      expect(await state('author')).toEqual({ isRated: false, isThanked: false });
    });

    it('refuses a missing entry', async () => {
      delete store['uhu-library/e1'];
      expect(await refusal(state('reader'))).toMatchObject({ code: 'not-found' });
    });
  });
});
