import { describe, expect, it } from 'vitest';
import {
  advanceCursor, allPhotoFiles, classifyUploadError, coalesced, CURSOR_OVERLAP_MS, downloadStart, hasWaitingDraftPhotos, pagesOf, parsePhotoMode, photoFileName, publishedPhotoFiles,
  isAuthoredJournal, nextPending, remoteChangeOf, retryWithBackoff, PEER_SECRET_REFRESH_MS, shouldRefreshPeerSecret,
} from './journal-sync.util';
import { formatHlc } from './journal-hlc.util';
import { FootprintView, ImageView } from './journal-view.util';
import { materialize } from './journal-merge.util';

const image = (key: string): ImageView => ({
  key, authorKey: 'bruno', width: 1, height: 1, path2048: `journals/j1/${key}-2048.jpg`, path400: `journals/j1/${key}-400.jpg`, localIdentifier: '',
});
const footprint = (key: string, publishState: 'draft' | 'published', imageKeys: string[]): FootprintView => ({
  key, journalKey: 'j1', plannedStopKey: '', title: '', placeName: '', date: '', time: '', publishState, hlcs: {}, lostValues: [],
  sections: [{ key: `b-${key}`, type: 'album', title: '', htmlContent: '', properties: { images: imageKeys.map((label) => ({ label })) }, authorKey: 'bruno', order: 'V', hlcs: {}, conflict: false }],
});

describe('journal sync util', () => {
  it('pages of 200 keep record order', () => {
    const records = Array.from({ length: 450 }, (_, i) => i);
    const pages = pagesOf(records, 200);
    expect(pages.map((p) => p.length)).toEqual([200, 200, 50]);
    expect(pages.flat()).toEqual(records);
  });

  it('exists → uploaded', () => expect(classifyUploadError('permission-denied', true, true)).toBe('uploaded'));
  it('denied, journal missing → stop', () => expect(classifyUploadError('permission-denied', false, false)).toBe('stop'));
  it('denied, journal there → skip', () => expect(classifyUploadError('permission-denied', false, true)).toBe('skip'));
  it('other → retry', () => expect(classifyUploadError('internal', false, true)).toBe('retry'));
  it('unavailable, journal missing → retry', () => expect(classifyUploadError('unavailable', false, false)).toBe('retry'));

  it('skips a refused record whose author is missing on the server, keeps it pending', () => {
    const rec = (id: string, journalKey: string) => ({ id, journalKey }) as never;
    const pending = [rec('a', 'j1'), rec('b', 'j1'), rec('c', 'j2')];
    expect(nextPending(pending, new Set(), new Set(['b'])).map((c) => c.id)).toEqual(['a', 'c']);
    expect(nextPending(pending, new Set(['j2']), new Set(['b'])).map((c) => c.id)).toEqual(['a']);
    // the next round starts with a fresh skipped set: the record is offered again
    expect(nextPending(pending, new Set(), new Set()).map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('cursor advances only past stored pages', () => {
    expect(advanceCursor(undefined, [])).toBeUndefined();
    expect(advanceCursor(5000, [7000, 6000])).toBe(7000);
    expect(advanceCursor(9000, [7000])).toBe(9000); // never back
  });

  it('downloads overlap the cursor by a minute', () => {
    expect(downloadStart(undefined)).toBe(0);
    expect(downloadStart(1_000_000)).toBe(1_000_000 - CURSOR_OVERLAP_MS);
    expect(downloadStart(10)).toBe(0);
  });

  it('only photos of published footprints are uploaded', () => {
    const images = new Map([['a', image('a')], ['b', image('b')]]);
    const files = publishedPhotoFiles([footprint('f1', 'published', ['a', 'missing']), footprint('f2', 'draft', ['b'])], images);
    expect(files).toEqual(['a-2048.jpg', 'a-400.jpg']);
    expect(allPhotoFiles(images)).toEqual(['a-2048.jpg', 'a-400.jpg', 'b-2048.jpg', 'b-400.jpg']);
    expect(photoFileName('journals/j1/x.jpg')).toBe('x.jpg');
  });

  it('a draft with photos that are not uploaded is reported', () => {
    const images = new Map([['a', image('a')], ['b', image('b')]]);
    const uploaded = (key: string) => ({ [`${key}-2048.jpg`]: { uploaded: true }, [`${key}-400.jpg`]: { uploaded: true } });
    expect(hasWaitingDraftPhotos([footprint('f1', 'draft', ['a'])], images, {})).toBe(true); // no row: not on this device
    expect(hasWaitingDraftPhotos([footprint('f1', 'draft', ['a'])], images, { 'a-2048.jpg': { uploaded: false } })).toBe(true);
    expect(hasWaitingDraftPhotos([footprint('f1', 'draft', ['a'])], images, uploaded('a'))).toBe(false);
    expect(hasWaitingDraftPhotos([footprint('f1', 'published', ['a'])], images, {})).toBe(false); // the sync counts these itself
    expect(hasWaitingDraftPhotos([footprint('f1', 'published', ['a']), footprint('f2', 'draft', ['a'])], images, {})).toBe(false);
    expect(hasWaitingDraftPhotos([footprint('f1', 'draft', [])], images, {})).toBe(false);
  });

  it('a waiting clip in a draft is not a waiting photo', () => {
    const clip = { ...image('c'), path2048: '', path400: '', videoPath: 'journals/j1/c-video.mp4' };
    expect(hasWaitingDraftPhotos([footprint('f1', 'draft', ['c'])], new Map([['c', clip]]), {})).toBe(false);
  });

  it('with the journal state, the photos of a published track section are uploaded too (spec 1.154 §6)', () => {
    const images = new Map([['t', image('t')]]);
    const state = materialize([{
      id: 'r1', journalKey: 'j1', deviceId: 'dev-b', seq: 1, hlc: formatHlc({ wall: 100, counter: 0, deviceId: 'dev-b' }), authorKey: 'bruno',
      entity: 'track', entityKey: 'trk__j1__t1', op: 'create',
      fields: { journalKey: 'j1', sections: [], photos: [{ imageKey: 't', lat: 47, lng: 8, takenAt: '2026-11-01T09:00:00Z' }] },
    }]);
    const fp: FootprintView = {
      ...footprint('f1', 'published', []),
      sections: [{ key: 's1', type: 'track', title: '', htmlContent: '', properties: { track: { trackKey: 'trk__j1__t1' } }, authorKey: 'bruno', order: 'V', hlcs: {}, conflict: false }],
    };
    expect(publishedPhotoFiles([fp], images, state)).toEqual(['t-2048.jpg', 't-400.jpg']);
    expect(publishedPhotoFiles([fp], images)).toEqual([]);
    expect(publishedPhotoFiles([{ ...fp, publishState: 'draft' }], images, state)).toEqual([]);
  });

  it('photo mode: stored value, else the old pause flag, else all', () => {
    expect(parsePhotoMode('uploadOnly', undefined)).toBe('uploadOnly');
    expect(parsePhotoMode(undefined, '1')).toBe('paused');
    expect(parsePhotoMode(undefined, '0')).toBe('all');
    expect(parsePhotoMode('nonsense', undefined)).toBe('all');
  });
});

describe('retryWithBackoff', () => {
  it('tries up to three times, waiting 2 s and 4 s, and returns the first success', async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await retryWithBackoff(async () => {
      calls++;
      if (calls < 3) throw new Error('resource-exhausted');
      return 'links';
    }, 3, 2000, async (ms) => { waits.push(ms); });
    expect(result).toBe('links');
    expect(calls).toBe(3);
    expect(waits).toEqual([2000, 4000]);
  });

  it('throws the last error after the last try', async () => {
    let calls = 0;
    await expect(retryWithBackoff(async () => { calls++; throw new Error(`fail ${calls}`); }, 3, 1, async () => undefined)).rejects.toThrow('fail 3');
    expect(calls).toBe(3);
  });
});

describe('remoteChangeOf', () => {
  const data = (wall: number, extra: Record<string, unknown> = {}) => ({
    id: 'r1', journalKey: 'j1', deviceId: 'dev-a', seq: 1, hlc: formatHlc({ wall, counter: 0, deviceId: 'dev-a' }), authorKey: 'bruno',
    entity: 'footprint', entityKey: 'f1', op: 'set', fields: { title: 'x' }, tenants: ['bkg'], uploadedAt: { seconds: 1 }, ...extra,
  });

  it('a stored record becomes a change without the server fields', () => {
    const change = remoteChangeOf(data(1000), 2000);
    expect(change).toEqual({ id: 'r1', journalKey: 'j1', deviceId: 'dev-a', seq: 1, hlc: formatHlc({ wall: 1000, counter: 0, deviceId: 'dev-a' }),
      authorKey: 'bruno', entity: 'footprint', entityKey: 'f1', op: 'set', fields: { title: 'x' } });
  });

  it('a record whose clock lies more than a day after its upload is dropped', () => {
    expect(remoteChangeOf(data(2000 + 25 * 60 * 60 * 1000), 2000)).toBeUndefined();
  });

  it('a malformed hlc is dropped', () => {
    expect(remoteChangeOf(data(1000, { hlc: 'nonsense' }), 2000)).toBeUndefined();
  });

  it('bases are carried through, the first-write sentinel included', () => {
    expect(remoteChangeOf(data(1000, { bases: { title: '', placeName: 'h1' } }), 2000)?.bases).toEqual({ title: '', placeName: 'h1' });
  });

  it('a malformed bases is dropped and the record counts as legacy', () => {
    expect(remoteChangeOf(data(1000, { bases: { title: 7 } }), 2000)).not.toHaveProperty('bases');
    expect(remoteChangeOf(data(1000, { bases: 'h1' }), 2000)).not.toHaveProperty('bases');
  });

  it('publishedPhotoFiles and allPhotoFiles include the mp4', () => {
    const video: ImageView = { ...image('n'), videoPath: 'journals/j1/n-video.mp4', durationSec: 12 };
    const images = new Map([['n', video]]);
    expect(allPhotoFiles(images)).toEqual(expect.arrayContaining(['n-2048.jpg', 'n-400.jpg', 'n-video.mp4']));
    expect(publishedPhotoFiles([footprint('f1', 'published', ['n'])], images)).toEqual(expect.arrayContaining(['n-2048.jpg', 'n-400.jpg', 'n-video.mp4']));
  });
});

describe('shouldRefreshPeerSecret', () => {
  it('always fetches without a cached secret', () => {
    expect(shouldRefreshPeerSecret(undefined, 1000, 1001)).toBe(true);
    expect(shouldRefreshPeerSecret('', 1000, 1001)).toBe(true);
  });
  it('fetches when there was no fetch yet', () => {
    expect(shouldRefreshPeerSecret('s', undefined, 5)).toBe(true);
  });
  it('skips within the window and fetches after it', () => {
    expect(shouldRefreshPeerSecret('s', 1000, 1000 + PEER_SECRET_REFRESH_MS - 1)).toBe(false);
    expect(shouldRefreshPeerSecret('s', 1000, 1000 + PEER_SECRET_REFRESH_MS)).toBe(true);
  });
  it('fetches when the clock went backwards', () => {
    expect(shouldRefreshPeerSecret('s', 5000, 1000)).toBe(true);
  });
});

describe('coalesced', () => {
  /** A run that ends when the test says so. */
  const manual = () => {
    const ends: { ok: () => void; fail: () => void }[] = [];
    const request = coalesced(() => new Promise<void>((resolve, reject) => ends.push({ ok: resolve, fail: () => reject(new Error('x')) })));
    return { ends, request };
  };
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

  it('runs at once', () => {
    const { ends, request } = manual();
    void request();
    expect(ends).toHaveLength(1);
  });
  it('any number of requests during a run lead to one more run after it', async () => {
    const { ends, request } = manual();
    void request();
    void request();
    void request();
    expect(ends).toHaveLength(1);
    ends[0].ok();
    await settled();
    expect(ends).toHaveLength(2);
    ends[1].ok();
    await settled();
    expect(ends).toHaveLength(2);
  });
  it('a request after the last run starts a new one', async () => {
    const { ends, request } = manual();
    void request();
    ends[0].ok();
    await settled();
    void request();
    expect(ends).toHaveLength(2);
  });
  it('a failed run rejects nothing and does not lose the waiting one', async () => {
    const { ends, request } = manual();
    const first = request();
    void request();
    ends[0].fail();
    await settled();
    expect(ends).toHaveLength(2);
    ends[1].ok();
    await expect(first).resolves.toBeUndefined();
  });
});

describe('isAuthoredJournal', () => {
  const doc = { authorKeys: ['kaiser', 'anna'], tenants: ['bkg'] };
  it('accepts an author of a journal of this tenant', () => {
    expect(isAuthoredJournal(doc, 'kaiser', 'bkg')).toBe(true);
  });
  it('refuses a journal of another tenant (one person, two tenants\' logins)', () => {
    expect(isAuthoredJournal(doc, 'kaiser', 'bka')).toBe(false);
  });
  it('refuses a non-author, an archived journal and a missing doc', () => {
    expect(isAuthoredJournal(doc, 'otto', 'bkg')).toBe(false);
    expect(isAuthoredJournal({ ...doc, isArchived: true }, 'kaiser', 'bkg')).toBe(false);
    expect(isAuthoredJournal(undefined, 'kaiser', 'bkg')).toBe(false);
  });
  it('refuses malformed fields and empty keys', () => {
    expect(isAuthoredJournal({ authorKeys: 'kaiser', tenants: ['bkg'] }, 'kaiser', 'bkg')).toBe(false);
    expect(isAuthoredJournal({ authorKeys: ['kaiser'] }, 'kaiser', 'bkg')).toBe(false);
    expect(isAuthoredJournal(doc, '', 'bkg')).toBe(false);
    expect(isAuthoredJournal(doc, 'kaiser', '')).toBe(false);
  });
});
