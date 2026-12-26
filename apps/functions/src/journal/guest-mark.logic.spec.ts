import { describe, expect, it } from 'vitest';

import { HERO_SECTION_SHAPE } from '@okr/shared-models';

import { contentMark, guestChanges, isGuestMarks, MARK_VERSION, MAX_MARKS, planSeen } from './guest-mark.logic';
import { footprintContent, guestSectionsOf, guestTrackOf, GuestTrack } from './guest.logic';

type Data = Record<string, unknown>;

/** The stored data of one footprint, as `guestView` reads it. */
function stored() {
  return {
    footprint: { title: 'Eis', placeName: 'Paradise Bay', date: '20270110', time: '1400', latitude: -64.8, longitude: -62.9, publishState: 'published' } as Data,
    order: ['s0', 's1', 's2', 's3', 's4'],
    sections: {
      s0: { footprintKey: 'f1', type: 'hero', title: '', properties: { hero: { label: 'p2' } } },
      s1: { footprintKey: 'f1', type: 'article', title: 'Am Morgen', content: { htmlContent: '<p>Kalt</p>' }, properties: { images: [{ label: 'p1' }, { label: 'p2' }] } },
      s2: { footprintKey: 'f1', type: 'article', title: 'Am Abend', content: { htmlContent: '<p>Still</p>' }, properties: { images: [] } },
      s3: { footprintKey: 'f1', type: 'video', title: 'Film', properties: { clips: [{ label: 'v1' }] } },
      s4: { footprintKey: 'f1', type: 'track', title: 'Spur', properties: { track: { trackKey: 't1' } } },
    } as Record<string, Data>,
    images: {
      p1: { path2048: 'tenant/t1/journal/j1/p1-2048.jpg' },
      p2: { path2048: 'tenant/t1/journal/j1/p2-2048.jpg' },
      p3: {},
      v1: { videoPath: 'tenant/t1/journal/j1/v1-video.mp4', path2048: 'tenant/t1/journal/j1/v1-2048.jpg' },
    } as Record<string, Data>,
    track: { name: 'Zodiac', startedAt: '2027-01-10T10:00:00.000Z', endedAt: '2027-01-10T11:00:00.000Z', distanceM: 4000, durationS: 3600, modes: [], sections: [{ mode: 'foot', distanceM: 4000, encoded: '_p~iF~ps|U', altitudes: '' }], photos: [{ imageKey: 'p1', t: 0, lat: -64.8, lng: -62.9 }] } as Data,
  };
}

function markOf(change?: (s: ReturnType<typeof stored>) => void, sign = 'sig-1', missingClips: string[] = []): string {
  const s = stored();
  change?.(s);
  const sections = guestSectionsOf(Object.entries(s.sections).map(([id, data]) => ({ id, data })), 'f1', s.order);
  const imageById = new Map(Object.entries(s.images));
  const tracks = new Map<string, GuestTrack>();
  const track = guestTrackOf(s.track, imageById, (path) => `${path}?${sign}`);
  if (track) tracks.set('t1', track);
  return contentMark(footprintContent(s.footprint, sections, imageById, 't1', 'j1', tracks, new Set(missingClips)));
}

const images = (s: ReturnType<typeof stored>, keys: string[]) => { s.sections['s1']['properties'] = { images: keys.map((label) => ({ label })) }; };

describe('contentMark of a footprint', () => {
  it('is 16 hex characters, the first one the version', () => {
    expect(markOf()).toMatch(/^[a-f0-9]{16}$/);
    expect(markOf()[0]).toBe(MARK_VERSION);
    expect(markOf((s) => { s.footprint['title'] = 'Schnee'; })[0]).toBe(MARK_VERSION);
  });

  it.each<[string, (s: ReturnType<typeof stored>) => void]>([
    ['title', (s) => { s.footprint['title'] = 'Schnee'; }],
    ['place name', (s) => { s.footprint['placeName'] = 'Deception'; }],
    ['position', (s) => { s.footprint['latitude'] = -63; }],
    ['date', (s) => { s.footprint['date'] = '20270111'; }],
    ['time', (s) => { s.footprint['time'] = '1500'; }],
    ['section title', (s) => { s.sections['s1']['title'] = 'Früh'; }],
    ['text', (s) => { s.sections['s1']['content'] = { htmlContent: '<p>Warm</p>' }; }],
    ['order of sections', (s) => { s.order = ['s0', 's2', 's1', 's3', 's4']; }],
    ['photo added', (s) => { s.images['p3'] = { path2048: 'x-2048.jpg' }; images(s, ['p1', 'p2', 'p3']); }],
    ['photo removed', (s) => { images(s, ['p1']); }],
    ['animation of a photo', (s) => { s.images['p1'] = { ...s.images['p1'], animPath: 'tenant/t1/journal/j1/p1.gif' }; }],
    ['photo replaced', (s) => { s.images['p1'] = { path2048: 'other-2048.jpg' }; }],
    ['clip removed', (s) => { s.sections['s3']['properties'] = { clips: [] }; }],
    ['clip replaced', (s) => { s.images['v1'] = { ...s.images['v1'], videoPath: 'tenant/t1/journal/j1/v1b-video.mp4' }; }],
    ['title image', (s) => { s.sections['s0']['properties'] = { hero: { label: 'p1' } }; }],
    ['track', (s) => { s.track['distanceM'] = 5000; }],
  ])('changes with the %s', (_name, change) => expect(markOf(change)).not.toBe(markOf()));

  // the record carries `path2048` and reaches the server before the file does: the mark cannot tell whether a photo is there
  it('changes when the record of a photo arrives', () => {
    const before = markOf((s) => { images(s, ['p1', 'p2', 'p4']); });
    const after = markOf((s) => { images(s, ['p1', 'p2', 'p4']); s.images['p4'] = { path2048: 'p4-2048.jpg' }; });
    expect(after).not.toBe(before);
  });

  it('changes when the file of a clip arrives', () => {
    expect(markOf(undefined, 'sig-1', ['v1'])).not.toBe(markOf());
  });

  it.each<[string, (s: ReturnType<typeof stored>) => void]>([
    ['a photo key', (s) => { images(s, ['p1', 'p2', 'gone']); }],
    ['a photo key with a record without path', (s) => { images(s, ['p1', 'p2', 'p3']); }],
    ['an empty article', (s) => { s.sections['s5'] = { footprintKey: 'f1', type: 'article', title: ' ', content: { htmlContent: '<p><br></p>' } }; s.order.push('s5'); }],
    ['an album without a photo', (s) => { s.sections['s5'] = { footprintKey: 'f1', type: 'album', title: 'Bilder', properties: { images: [{ label: 'gone' }] } }; s.order.push('s5'); }],
    ['a video without a clip', (s) => { s.sections['s5'] = { footprintKey: 'f1', type: 'video', title: 'Film' }; s.order.push('s5'); }],
    ['a track that is gone', (s) => { s.sections['s5'] = { footprintKey: 'f1', type: 'track', title: 'Weg', properties: { track: { trackKey: 'gone' } } }; s.order.push('s5'); }],
    ['an empty animation path', (s) => { s.images['p1'] = { ...s.images['p1'], animPath: '' }; }],
    ['a clip key', (s) => { s.sections['s3']['properties'] = { clips: [{ label: 'v1' }, { label: 'gone' }] }; }],
  ])('ignores %s the guest sees nothing of', (_name, change) => expect(markOf(change)).toBe(markOf()));

  it('ignores a title image the guest sees nothing of', () => {
    const none = markOf((s) => { s.sections['s0']['properties'] = {}; });
    expect(markOf((s) => { s.sections['s0']['properties'] = { hero: { label: 'gone' } }; })).toBe(none);
  });

  it('changes when an empty article gets a text, and with a map, which needs nothing', () => {
    const empty = { footprintKey: 'f1', type: 'article', title: '' };
    expect(markOf((s) => { s.sections['s5'] = { ...empty, content: { htmlContent: '<p>Neu</p>' } }; s.order.push('s5'); })).not.toBe(markOf());
    expect(markOf((s) => { s.sections['s5'] = { ...empty, type: 'map' }; s.order.push('s5'); })).not.toBe(markOf());
  });

  it('stays when a save writes out the defaults of the section type', () => {
    expect(markOf((s) => {
      s.sections['s0']['properties'] = { ...structuredClone(HERO_SECTION_SHAPE.properties), ...s.sections['s0']['properties'] as Data };
      s.sections['s1']['feedback'] = { comments: true, reactions: true, imageComments: true, imageReactions: true };
    })).toBe(markOf());
  });

  it.each<[string, (s: ReturnType<typeof stored>) => void]>([
    ['comments, reactions and likes', (s) => { s.footprint['likes'] = 3; s.sections['s1']['comments'] = [{ text: 'Hoi' }]; }],
    ['weather', (s) => { s.footprint['weather'] = { code: 3 }; }],
    ['feedback switches', (s) => { s.sections['s1']['feedback'] = { comments: false, reactions: false }; }],
    ['another order of object keys', (s) => {
      s.footprint = Object.fromEntries(Object.entries(s.footprint).reverse());
      s.sections['s1'] = Object.fromEntries(Object.entries(s.sections['s1']).reverse());
    }],
  ])('stays with %s', (_name, change) => expect(markOf(change)).toBe(markOf()));

  it('stays with another signature of the urls', () => expect(markOf(undefined, 'sig-2')).toBe(markOf()));

  it('is independent of the key order at any depth', () => {
    expect(contentMark({ a: 1, b: [{ c: 2, d: 3 }] })).toBe(contentMark({ b: [{ d: 3, c: 2 }], a: 1 }));
  });
});

const T0 = '2027-01-10T10:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const A = `1${'a'.repeat(15)}`;
const B = `1${'b'.repeat(15)}`;
const C = `1${'c'.repeat(15)}`;

describe('planSeen', () => {
  const seen = { seen: { f1: A }, seenAt: T0 };
  const rotated = { seen: { f1: B }, baseline: { f1: A }, seenAt: T0 };

  it('stores the marks of the first visit without a baseline', () => {
    expect(planSeen({}, { f1: A }, T0)).toEqual({ seen: { f1: A }, seenAt: T0 });
  });

  it('keeps no baseline during the first visit', () => {
    expect(planSeen(seen, { f1: A }, at(10))).toEqual({ seen: { f1: A }, seenAt: at(10) });
  });

  it('merges old and new marks within a visit, the new ones win', () => {
    expect(planSeen({ seen: { f1: A, f2: A }, baseline: { f1: C }, seenAt: T0 }, { f2: B, f3: B }, at(29)))
      .toEqual({ seen: { f1: A, f2: B, f3: B }, baseline: { f1: C }, seenAt: at(29) });
  });

  it('moves the baseline after 30 minutes without activity', () => {
    expect(planSeen({ ...seen, baseline: { f9: C } }, { f2: B }, at(31))).toEqual({ seen: { f2: B }, baseline: { f1: A }, seenAt: at(31) });
  });

  it('a call without marks only renews a running visit', () => {
    expect(planSeen(rotated, undefined, at(5))).toEqual({ ...rotated, seenAt: at(5) });
  });

  it('a call without marks does not renew an old visit, so the next one with marks rotates', () => {
    expect(planSeen(rotated, undefined, at(14 * 60))).toEqual(rotated);
    expect(planSeen(planSeen(rotated, undefined, at(14 * 60)), { f1: C }, at(14 * 60 + 1))).toMatchObject({ baseline: { f1: B } });
  });

  it('a call without marks and nothing stored stores nothing', () => {
    expect(planSeen({}, undefined, T0)).toEqual({});
  });

  it.each([['with marks', { f1: A }], ['without marks', undefined]])('never takes seenAt back (%s)', (_name, marks) => {
    expect(planSeen(seen, marks, at(-5)).seenAt).toBe(T0);
  });

  it('a visit of an empty journal makes everything new next time', () => {
    const first = planSeen({}, {}, T0);
    const next = planSeen(first, { f1: A }, at(31));
    expect(next.baseline).toEqual({});
    expect(guestChanges(next.baseline, { f1: A })).toEqual({ new: ['f1'], changed: [] });
  });

  it('takes only the three fields from a stored document', () => {
    expect(planSeen({ ...seen, visits: 3 } as never, undefined, at(14 * 60))).toEqual(seen);
  });

  it(`keeps at most ${MAX_MARKS} marks, the new ones first`, () => {
    const many = (prefix: string) => Object.fromEntries(Array.from({ length: MAX_MARKS }, (_, i) => [`${prefix}${i}`, A]));
    let state = planSeen({}, many('a'), T0);
    state = planSeen(state, many('b'), at(1));
    expect(Object.keys(state.seen ?? {})).toEqual(Object.keys(many('b')));
  });
});

describe('guestChanges', () => {
  it('answers nothing without a baseline', () => expect(guestChanges(undefined, { f1: A })).toEqual({ new: [], changed: [] }));

  it('names new and changed footprints, never removed ones', () => {
    expect(guestChanges({ f1: A, f2: A, gone: A }, { f1: A, f2: B, f3: C })).toEqual({ new: ['f3'], changed: ['f2'] });
  });

  it('does not call a footprint changed whose marks are of different versions', () => {
    expect(guestChanges({ f1: A, f2: A }, { f1: `2${'b'.repeat(15)}`, f2: B, f3: `2${'b'.repeat(15)}` })).toEqual({ new: ['f3'], changed: ['f2'] });
  });

  it('treats a key such as constructor as any other', () => {
    expect(guestChanges({}, { constructor: A })).toEqual({ new: ['constructor'], changed: [] });
  });
});

describe('isGuestMarks', () => {
  it('accepts up to 500 marks', () => {
    expect(isGuestMarks({})).toBe(true);
    expect(isGuestMarks(Object.fromEntries(Array.from({ length: MAX_MARKS }, (_, i) => [`f${i}`, A])))).toBe(true);
  });

  it.each<[string, unknown]>([
    ['501 marks', Object.fromEntries(Array.from({ length: MAX_MARKS + 1 }, (_, i) => [`f${i}`, A]))],
    ['a short mark', { f1: 'abc' }],
    ['a mark that is not hex', { f1: 'g'.repeat(16) }],
    ['a mark that is no string', { f1: 1 }],
    ['a path as key', { 'a/b': A }],
    ['a dotted key', { 'a.b': A }],
    ['a reserved key', JSON.parse(`{"__proto__":"${A}"}`)],
    ['another reserved key', { __name__: A }],
    ['an array', [A]],
    ['a string', 'f1'],
  ])('refuses %s', (_name, value) => expect(isGuestMarks(value)).toBe(false));
});
