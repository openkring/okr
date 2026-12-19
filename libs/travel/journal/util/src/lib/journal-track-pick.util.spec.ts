import { describe, expect, it } from 'vitest';
import { TripModel } from '@okr/shared-models';
import { JOURNAL_MAP_LAYER_IDS } from '@okr/cms-section-util';

import { BASE_LAYER_IDS, BaseLayerOption } from './journal-base-layer.util';
import { GIBS_BLUE_MARBLE } from './journal-map.util';
import { TrackCopyInput, trackCopyOf, TrackView } from './journal-track.util';
import {
  boundsOf, flyoverBounds, flyoverLayers, isTrackOutdated, localWallClock, trackCorrection, trackDate, trackPhotoPlan, trackPickItems, trackSummary, trackTileSources,
} from './journal-track-pick.util';
import { ImageView } from './journal-view.util';

function trip(okey: string, startedAt: string, over: Partial<TripModel> = {}): TripModel {
  return {
    okey, name: `Trip ${okey}`, type: 'tracker', startDate: startedAt.slice(0, 10).replace(/-/g, ''),
    track: {
      personKey: 'p1', ownerUid: 'u1', startedAt, endedAt: startedAt, durationS: 60, photos: [],
      sections: [
        { mode: 'foot', detected: true, startedAt, endedAt: startedAt, distanceM: 1000.4, pointsPath: '' },
        { mode: 'train', detected: true, startedAt, endedAt: startedAt, distanceM: 2000, pointsPath: '' },
        { mode: 'foot', detected: true, startedAt, endedAt: startedAt, distanceM: 500, pointsPath: '' },
      ],
    },
    ...over,
  } as TripModel;
}

function track(key: string, startedAt: string): TrackView {
  return { key, authorKey: 'p2', tripKey: key.replace('trk__j1__', ''), name: `Track ${key}`, startedAt, endedAt: startedAt, distanceM: 42, durationS: 1,
    modes: ['bike'], sections: [], photos: [] };
}

function image(key: string, over: Partial<ImageView> = {}): ImageView {
  return { key, authorKey: 'p1', width: 1, height: 1, path2048: '', path400: '', localIdentifier: '', ...over };
}

describe('the journal map layer ids', () => {
  it('the map section form offers exactly the journal base layers (hand-synced list in cms-section-util)', () => {
    expect([...JOURNAL_MAP_LAYER_IDS]).toEqual([...BASE_LAYER_IDS]);
  });
});

describe('localWallClock / trackDate', () => {
  it('turns an ISO instant into this device’s wall clock and view date', () => {
    const iso = '2026-11-01T08:05:09Z';
    const d = new Date(iso);
    const two = (n: number) => String(n).padStart(2, '0');
    expect(localWallClock(iso)).toBe(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:09`);
    expect(trackDate(iso)).toBe(`${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()}`);
  });

  it('gives empty strings for an unreadable instant', () => {
    expect(localWallClock('')).toBe('');
    expect(localWallClock('nonsense')).toBe('');
    expect(trackDate('')).toBe('');
  });
});

describe('trackSummary', () => {
  it('joins name, date and distance', () => {
    const summary = trackSummary({ name: 'Uetliberg', startedAt: '2026-11-01T12:00:00Z', distanceM: 12345 }, 'Strecke');
    expect(summary).toBe(`Uetliberg · ${trackDate('2026-11-01T12:00:00Z')} · 12.3 km`);
  });

  it('takes the fallback name and leaves out empty parts', () => {
    expect(trackSummary({ name: '  ', startedAt: '', distanceM: 0 }, 'Strecke')).toBe('Strecke');
  });
});

describe('trackPickItems', () => {
  it('puts the footprint day on top, then my other trips, then the journal’s other tracks — each newest first, each once', () => {
    const mine = [trip('t3', '2026-11-03T08:00:00Z'), trip('t2', '2026-11-02T09:00:00Z'), trip('t2b', '2026-11-02T15:00:00Z'), trip('t1', '2026-11-01T08:00:00Z')];
    const ofDay = [trip('t2', '2026-11-02T09:00:00Z'), trip('t2b', '2026-11-02T15:00:00Z')];
    const journal = [track('trk__j1__t1', '2026-11-01T08:00:00Z'), track('trk__j1__other', '2026-10-30T08:00:00Z'), track('trk__j1__newer', '2026-11-05T08:00:00Z')];
    const items = trackPickItems('j1', mine, ofDay, journal);
    expect(items.map((i) => i.key)).toEqual(['trk__j1__t2b', 'trk__j1__t2', 'trk__j1__t3', 'trk__j1__t1', 'trk__j1__newer', 'trk__j1__other']);
    expect(items.find((i) => i.key === 'trk__j1__t1')?.inJournal).toBe(true);
    expect(items.find((i) => i.key === 'trk__j1__t3')?.inJournal).toBe(false);
    expect(items.find((i) => i.key === 'trk__j1__other')).toMatchObject({ inJournal: true, tripKey: 'other', name: 'Track trk__j1__other', distanceM: 42 });
  });

  it('R6: a trip attached in journal A is not in journal B — B lists it as not in the journal, under B\'s key', () => {
    const [item] = trackPickItems('jB', [trip('t1', '2026-11-01T08:00:00Z')], [], []); // B's tracks: none (A's are not passed)
    expect(item).toMatchObject({ key: 'trk__jB__t1', inJournal: false });
  });

  it('leaves out a trip whose key the server would refuse', () => {
    expect(trackPickItems('j1', [trip('a/b', '2026-11-01T08:00:00Z')], [], [])).toEqual([]);
  });

  it('sums the distance and lists the modes in order of first appearance', () => {
    const [item] = trackPickItems('j1', [trip('t1', '2026-11-01T08:00:00Z')], [], []);
    expect(item).toMatchObject({ key: 'trk__j1__t1', tripKey: 't1', name: 'Trip t1', distanceM: 3500, modes: ['foot', 'train'] });
  });

  it('leaves out trips without recorded sections; offline only the journal’s tracks are listed', () => {
    const empty = trip('t0', '2026-11-01T08:00:00Z');
    (empty.track as NonNullable<TripModel['track']>).sections = [];
    expect(trackPickItems('j1', [empty, { ...empty, okey: 'nt', track: undefined } as TripModel], [], [])).toEqual([]);
    expect(trackPickItems('j1', [], [], [track('trk__j1__a', '2026-11-01T08:00:00Z')]).map((i) => i.key)).toEqual(['trk__j1__a']);
  });
});

describe('trackPhotoPlan', () => {
  const photo = (assetId: string, over: Record<string, unknown> = {}) =>
    ({ assetId, takenAt: '2026-11-01T09:00:00Z', lat: 47, lng: 8, ownGps: true, hidden: false, ...over });

  it('reuses photos the journal has (by recorded image key or by PhotoKit id) and imports the rest once; hidden ones never', () => {
    const t = trip('t1', '2026-11-01T08:00:00Z');
    (t.track as NonNullable<TripModel['track']>).photos = [
      photo('A1', { imageKey: 'img-1' }), // recorded image key, present
      photo('A2', { imageKey: 'img-gone' }), // recorded key not in this journal, but the photo was imported here before
      photo('A3'), // new
      photo('A3'), // duplicate
      photo('A4', { hidden: true }),
      photo('A5', { imageKey: 'img-gone-too' }), // recorded key elsewhere, not here: import
    ] as never;
    const images = [image('img-1'), image('img-2', { localIdentifier: 'A2' }), image('clip', { localIdentifier: 'A3', videoPath: 'x.mp4' })];
    const plan = trackPhotoPlan(t, images);
    expect(plan.keys).toEqual({ A1: 'img-1', A2: 'img-2' });
    expect(plan.toImport.map((p) => p.assetId)).toEqual(['A3', 'A5']);
  });
});

describe('boundsOf', () => {
  it('is the box around the finite points, undefined without one', () => {
    expect(boundsOf([{ lat: 47, lng: 8 }, { lat: 46, lng: 9 }, { lat: Number.NaN, lng: 0 }])).toEqual([8, 46, 9, 47]);
    expect(boundsOf([])).toBeUndefined();
  });
});

describe('trackTileSources (ruling R4)', () => {
  const swiss = { urlTemplate: 'https://wmts.geo.admin.ch/{z}/{x}/{y}.jpeg', maxNativeZoom: 18, attribution: 'swisstopo' };
  const local = { urlTemplate: 'file:///tiles/gibs/{z}/{x}/{y}.jpg', maxNativeZoom: 4, attribution: 'NASA' };
  const vector = { urlTemplate: 'file:///tiles/osm/{z}/{x}/{y}.mvt', maxNativeZoom: 14, attribution: 'OSM', kind: 'vector' as const };
  const options: BaseLayerOption[] = [
    { id: 'google-roadmap', kind: 'google', googleType: 'roadmap', sources: [{ urlTemplate: 'https://tile.googleapis.com/{z}', maxNativeZoom: 22, attribution: '' }] },
    { id: 'swisstopo-live', kind: 'live', sources: [GIBS_BLUE_MARBLE, swiss] },
    { id: 'offline-osm', kind: 'offline', sources: [local, vector] },
    { id: 'offline-satellite', kind: 'offline', sources: [local] },
    { id: 'world', kind: 'background', sources: [GIBS_BLUE_MARBLE] },
  ];

  it('passes a raster, non-Google selection as it is', () => {
    expect(trackTileSources(options, 'swisstopo-live', true)).toEqual([GIBS_BLUE_MARBLE, swiss]);
    expect(trackTileSources(options, 'offline-satellite', false)).toEqual([local]);
  });

  it('passes nothing for Google or a vector layer online (the track map falls back to swisstopo)', () => {
    expect(trackTileSources(options, 'google-roadmap', true)).toBeUndefined();
    expect(trackTileSources(options, 'offline-osm', true)).toBeUndefined();
    expect(trackTileSources(options, 'unknown', true)).toBeUndefined();
  });

  it('offline it takes the first raster layer instead, never Google or vector tiles', () => {
    const offline = options.filter((o) => o.kind !== 'live' && o.kind !== 'google'); // what an offline iPad is offered
    expect(trackTileSources(offline, 'offline-osm', false)).toEqual([local]);
    expect(trackTileSources(offline, 'google-roadmap', false)).toEqual([local]); // a stored Google choice
    expect(trackTileSources([options[2]], 'offline-osm', false)).toBeUndefined(); // no raster layer at all
  });
});

describe('flyoverLayers', () => {
  const option = (id: BaseLayerOption['id'], kind: BaseLayerOption['kind'], vector = false): BaseLayerOption =>
    ({ id, kind, sources: [{ ...GIBS_BLUE_MARBLE, ...(vector ? { kind: 'vector' as const } : {}) }] });
  const options = [
    option('google-satellite', 'google'), option('swisstopo-live', 'live'), option('offline-osm', 'offline', true), option('offline-satellite', 'offline'), option('world', 'background'),
  ];
  const ids = (selected?: string) => flyoverLayers(options, selected).map((o) => o.id);

  it('offers raster layers only, never Google, starting with the selected one', () => {
    expect(ids('world')).toEqual(['world', 'swisstopo-live', 'offline-satellite']);
  });
  it('starts on the downloaded satellite map when the selected layer cannot be drawn, else on the first', () => {
    expect(ids('google-satellite')[0]).toBe('offline-satellite');
    expect(flyoverLayers(options.filter((o) => o.id !== 'offline-satellite'), undefined)[0].id).toBe('swisstopo-live');
  });
  it('the bounds cover the start and every leg', () => {
    expect(flyoverBounds({ start: { lat: 47, lng: 8 }, legs: [{ path: [[8, 47], [10, 45]] }] })).toEqual([8, 45, 10, 47]);
  });
});

describe('trackCorrection', () => {
  const line = (lat: number) => [{ lat, lng: 8, t: 0 }, { lat: lat + 0.01, lng: 8.01, t: 60_000 }];
  const inputs = (t: TripModel, points = line(47)): TrackCopyInput[] => (t.track?.sections ?? []).map((s) => ({ mode: s.mode, points, distanceM: s.distanceM }));
  const held = (t: TripModel, keys: Record<string, string> = {}): TrackView => ({ key: 'trk__j1__t1', authorKey: 'p1', ...trackCopyOf(t, inputs(t), keys) });
  const photo = (assetId: string, hidden = false) => ({ assetId, takenAt: `2027-01-14T0${assetId.length}:00:00Z`, lat: 47, lng: 8, ownGps: true, hidden });
  const image = (key: string, localIdentifier?: string) => ({ key, localIdentifier }) as ImageView;
  const base = trip('t1', '2027-01-14T08:00:00Z');
  const changedTrack = (over: object): TripModel => ({ ...base, track: { ...base.track, ...over } }) as TripModel;

  it('nothing to write for an unchanged trip', () => {
    expect(isTrackOutdated(held(base), base, [])).toBe(false);
    expect(trackCorrection(held(base), base, inputs(base), [])).toBeUndefined();
  });

  it('a corrected means of transport and distance: only the changed fields', () => {
    const sections = (base.track?.sections ?? []).map((s, n) => (n === 1 ? { ...s, mode: 'bus' as const, distanceM: 2500 } : s));
    const corrected = changedTrack({ sections });
    expect(isTrackOutdated(held(base), corrected, [])).toBe(true);
    const fields = trackCorrection(held(base), corrected, inputs(corrected), []);
    expect(Object.keys(fields ?? {}).sort()).toEqual(['distanceM', 'modes', 'sections']);
    expect(fields?.modes).toEqual(['foot', 'bus']);
  });

  it('a new name', () => {
    expect(trackCorrection(held(base), { ...base, name: 'Gipfel' } as TripModel, inputs(base), [])).toEqual({ name: 'Gipfel' });
  });

  it('keeps the copy when the points could not be read, or the trip is archived or without a recording', () => {
    const renamed = { ...base, name: 'Gipfel' } as TripModel;
    expect(trackCorrection(held(base), renamed, inputs(renamed, []), [])).toBeUndefined();
    expect(trackCorrection(held(base), renamed, [], [])).toBeUndefined();
    const archived = { ...renamed, isArchived: true } as TripModel;
    expect(isTrackOutdated(held(base), archived, [])).toBe(false);
    expect(trackCorrection(held(base), archived, inputs(archived), [])).toBeUndefined();
    expect(isTrackOutdated(held(base), changedTrack({ sections: [] }), [])).toBe(false);
  });

  it('a trip stored without photos takes none away', () => {
    const before = changedTrack({ photos: [photo('a')] });
    expect(isTrackOutdated(held(before, { a: 'i1' }), changedTrack({ photos: undefined }), [image('i1', 'a')])).toBe(false);
  });

  it('a photo imported twice keeps the image the track shows, in any order of the images', () => {
    const before = changedTrack({ photos: [photo('a')] });
    const images = [image('i1', 'a'), image('i2', 'a')];
    expect(isTrackOutdated(held(before, { a: 'i2' }), before, images)).toBe(false);
    expect(trackPhotoPlan(before, images).keys).toEqual(trackPhotoPlan(before, [...images].reverse()).keys);
  });

  it('a photo hidden in the tracker (gone from the stored trip) leaves the track, one that cannot be matched stays', () => {
    const before = changedTrack({ photos: [photo('a'), photo('bb')] });
    const track = held(before, { a: 'i1', bb: 'i2' });
    track.photos.push({ imageKey: 'i3', lat: 47, lng: 8, takenAt: '2027-01-14T09:00:00Z' });
    const images = [image('i1', 'a'), image('i2', 'bb'), image('i3')];
    expect(isTrackOutdated(track, before, images)).toBe(false);
    const after = changedTrack({ photos: [photo('a')] });
    expect(isTrackOutdated(track, after, images)).toBe(true);
    expect(trackCorrection(track, after, inputs(after), images)?.photos?.map((p) => p.imageKey)).toEqual(['i1', 'i3']);
  });

  it('a new photo is added once it was imported', () => {
    const after = changedTrack({ photos: [photo('a')] });
    expect(trackCorrection(held(base), after, inputs(after), [])).toBeUndefined();
    expect(trackCorrection(held(base), after, inputs(after), [], { a: 'i9' })?.photos?.map((p) => p.imageKey)).toEqual(['i9']);
  });
});
