import { describe, expect, it } from 'vitest';
import { footprintEntityKeys, localHintDue, safetyOf, worstSafety } from './journal-safety.util';
import { FootprintView } from './journal-view.util';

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
      key: 'fp1', journalKey: 'j1', title: '', placeName: '', date: '', time: '', publishState: 'published', hlcs: {}, lostValues: [],
      sections: [
        { key: 's1', type: 'album', title: '', htmlContent: '', properties: { images: [{ label: 'i1' }, { label: 'i2' }] }, authorKey: 'b', order: 'V', hlcs: {}, conflict: false },
        { key: 's2', type: 'album', title: '', htmlContent: '', properties: { clips: [{ label: 'c1' }] }, authorKey: 'b', order: 'W', hlcs: {}, conflict: false },
      ],
    };
    expect(footprintEntityKeys(fp)).toEqual(new Set(['fp1', 's1', 's2', 'i1', 'i2', 'c1']));
  });
});
