import { describe, expect, it } from 'vitest';
import { JournalChange } from '@okr/shared-models';
import { formatHlc } from './journal-hlc.util';
import { materialize } from './journal-merge.util';
import {
  footprintEntityKeys, footprintPhotoFiles, JournalSafetyData, knownSafety, localHintDue, safetyOf, safetyOfKeys, waitingClip, worstSafety,
} from './journal-safety.util';
import { FootprintView, ImageView } from './journal-view.util';

describe('safetyOf', () => {
  const photo = (file: string, uploaded = false, peerHeld = false) => ({ file, uploaded, peerHeld });
  it('is server when nothing is pending', () =>
    expect(safetyOf({ ownPendingSeqs: [], peerHeldSeq: 0, photos: [photo('a-400.jpg', true), photo('a-2048.jpg', true)] })).toBe('server'));
  it('is local when an own change is beyond what a peer holds', () =>
    expect(safetyOf({ ownPendingSeqs: [7], peerHeldSeq: 6, photos: [] })).toBe('local'));
  it('is peer when every pending own change is held by a peer', () =>
    expect(safetyOf({ ownPendingSeqs: [5, 6], peerHeldSeq: 6, photos: [] })).toBe('peer'));
  it('is local when a photo is neither uploaded nor held by a peer', () =>
    expect(safetyOf({ ownPendingSeqs: [], peerHeldSeq: 0, photos: [photo('a-400.jpg')] })).toBe('local'));
  it('a waiting video does not make a page local', () =>
    expect(safetyOf({ ownPendingSeqs: [], peerHeldSeq: 0, photos: [photo('a-400.jpg', true), photo('v-video.mp4')] })).toBe('server'));
  it('is peer when a photo is held by a peer but not uploaded', () =>
    expect(safetyOf({ ownPendingSeqs: [], peerHeldSeq: 0, photos: [photo('a-400.jpg', false, true)] })).toBe('peer'));
});

describe('worstSafety', () => {
  it('local wins', () => expect(worstSafety(['server', 'peer', 'local'])).toBe('local'));
  it('peer beats server', () => expect(worstSafety(['server', 'peer'])).toBe('peer'));
  it('empty is server', () => expect(worstSafety([])).toBe('server'));
});

describe('localHintDue', () => {
  it('not before 24 h', () => expect(localHintDue(0, 24 * 3600_000 - 1)).toBe(false));
  it('from 24 h on', () => expect(localHintDue(0, 24 * 3600_000)).toBe(true));
  it('never without a start', () => expect(localHintDue(undefined, 1e12)).toBe(false));
});

describe('footprintEntityKeys', () => {
  it('holds the footprint, its sections and their images and clips', () => {
    const fp: FootprintView = {
      key: 'fp1', journalKey: 'j1', plannedStopKey: '', title: '', placeName: '', date: '', time: '', publishState: 'published', hlcs: {}, lostValues: [],
      sections: [
        { key: 's1', type: 'album', title: '', htmlContent: '', properties: { images: [{ label: 'i1' }, { label: 'i2' }] }, authorKey: 'b', order: 'V', hlcs: {}, conflict: false },
        { key: 's2', type: 'album', title: '', htmlContent: '', properties: { clips: [{ label: 'c1' }] }, authorKey: 'b', order: 'W', hlcs: {}, conflict: false },
      ],
    };
    expect(footprintEntityKeys(fp)).toEqual(new Set(['fp1', 's1', 's2', 'i1', 'i2', 'c1']));
  });
});

describe('footprintEntityKeys of a track page (R5)', () => {
  const fp: FootprintView = {
    key: 'fp1', journalKey: 'j1', plannedStopKey: '', title: '', placeName: '', date: '', time: '', publishState: 'published', hlcs: {}, lostValues: [],
    sections: [
      { key: 's1', type: 'track', title: '', htmlContent: '', properties: { track: { trackKey: 'trk__j1__t1' } }, authorKey: 'b', order: 'V', hlcs: {}, conflict: false },
    ],
  };
  it('holds the track key without a state', () => expect(footprintEntityKeys(fp)).toEqual(new Set(['fp1', 's1', 'trk__j1__t1'])));
  it('holds the track photos with the state', () => {
    const track: JournalChange = {
      id: 'r1', journalKey: 'j1', deviceId: 'd', seq: 1, hlc: formatHlc({ wall: 100, counter: 0, deviceId: 'd' }), authorKey: 'b', entity: 'track', entityKey: 'trk__j1__t1', op: 'create',
      fields: { journalKey: 'j1', photos: [{ imageKey: 'img1', lat: 1, lng: 2 }] },
    };
    expect(footprintEntityKeys(fp, materialize([track]))).toEqual(new Set(['fp1', 's1', 'trk__j1__t1', 'img1']));
  });
});

describe('footprintPhotoFiles', () => {
  const image = (key: string, video = false): ImageView => ({
    key, authorKey: 'b', width: 1, height: 1, path2048: `photos/j1/${key}-2048.jpg`, path400: `photos/j1/${key}-400.jpg`, localIdentifier: '',
    ...(video ? { videoPath: `photos/j1/${key}-video.mp4` } : {}),
  });
  const images = new Map([['i1', image('i1')], ['c1', image('c1', true)]]);
  it('names both sizes and the clip of a published page', () =>
    expect(footprintPhotoFiles('published', new Set(['fp1', 'i1', 'c1', 'x']), images).sort())
      .toEqual(['c1-2048.jpg', 'c1-400.jpg', 'c1-video.mp4', 'i1-2048.jpg', 'i1-400.jpg']));
  it('names nothing for a draft: its photos are not uploaded', () => expect(footprintPhotoFiles('draft', new Set(['i1']), images)).toEqual([]));
});

describe('safetyOfKeys', () => {
  const data = (over: Partial<JournalSafetyData> = {}): JournalSafetyData => ({ pending: [], peerHeldSeq: 0, peerPhotos: [], photoRows: {}, ...over });
  const keys = new Set(['fp1', 's1']);
  it('is server when nothing of the page waits', () =>
    expect(safetyOfKeys(keys, [], data({ pending: [{ entityKey: 'other', deviceId: 'me', seq: 3 }] }), 'me')).toBe('server'));
  it('is local for an own change of the page beyond the peer', () =>
    expect(safetyOfKeys(keys, [], data({ pending: [{ entityKey: 's1', deviceId: 'me', seq: 3 }], peerHeldSeq: 2 }), 'me')).toBe('local'));
  it('is peer for a waiting change another device wrote', () =>
    expect(safetyOfKeys(keys, [], data({ pending: [{ entityKey: 's1', deviceId: 'anna', seq: 9 }] }), 'me')).toBe('peer'));
  it('all keys when undefined', () =>
    expect(safetyOfKeys(undefined, [], data({ pending: [{ entityKey: 'other', deviceId: 'me', seq: 3 }] }), 'me')).toBe('local'));
  it('a photo not on this iPad does not count; one without a row does (safe side)', () => {
    expect(safetyOfKeys(keys, ['a-400.jpg'], data({ photoRows: { 'a-400.jpg': { uploaded: false, present: false } } }), 'me')).toBe('server');
    expect(safetyOfKeys(keys, ['a-400.jpg'], data(), 'me')).toBe('local');
  });
  it('a photo held by a peer is peer, an uploaded one server', () => {
    expect(safetyOfKeys(keys, ['a-400.jpg'], data({ photoRows: { 'a-400.jpg': { uploaded: false, present: true } }, peerPhotos: ['a-400.jpg'] }), 'me')).toBe('peer');
    expect(safetyOfKeys(keys, ['a-400.jpg'], data({ photoRows: { 'a-400.jpg': { uploaded: true, present: true } } }), 'me')).toBe('server');
  });
});

describe('knownSafety', () => {
  it('is unknown before the data is loaded, never server', () => expect(knownSafety(undefined, ['a-400.jpg'], undefined, 'me')).toBeUndefined());
  it('decides once loaded', () =>
    expect(knownSafety(undefined, [], { pending: [{ entityKey: 'x', deviceId: 'me', seq: 1 }], peerHeldSeq: 0, peerPhotos: [], photoRows: {} }, 'me')).toBe('local'));
});

describe('waitingClip', () => {
  const rows = { 'c-video.mp4': { uploaded: false, present: true }, 'd-video.mp4': { uploaded: true, present: true }, 'e-video.mp4': { uploaded: false, present: false } };
  it('a present, not uploaded clip waits', () => expect(waitingClip(['a-400.jpg', 'c-video.mp4'], rows)).toBe(true));
  it('uploaded or absent clips do not', () => expect(waitingClip(['d-video.mp4', 'e-video.mp4', 'x-video.mp4'], rows)).toBe(false));
});
