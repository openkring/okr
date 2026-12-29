import { describe, expect, it } from 'vitest';
import { CLOSING_MS, FlyStop, flyoverInputOf, flyoverTimeline, greatCircle, OPENING_MS, sameFlight, stopTime } from './journal-flyover.util';
import { FootprintView, ImageView } from './journal-view.util';

const stop = (key: string, lng: number, lat: number, at: string, transport?: FlyStop['transport']): FlyStop => ({ key, lat, lng, at, title: key, transport });

describe('journal flyover timeline', () => {
  it('fewer than two stops give no timeline', () => {
    expect(flyoverTimeline([], [])).toBeUndefined();
    expect(flyoverTimeline([stop('a', 0, 0, '2027-01-01T10:00')], [])).toBeUndefined();
  });

  it('a leg takes the transport of its end stop', () => {
    const t = flyoverTimeline([stop('a', -68.3, -54.8, '2027-01-08T10:00'), stop('b', -60.6, -63.0, '2027-01-10T09:00', 'ship')], []);
    expect(t?.legs).toHaveLength(1);
    expect(t?.legs[0].transport).toBe('ship');
    expect(t?.legs[0].to.key).toBe('b');
    expect(t?.start.key).toBe('a');
  });

  it('photo points between two stops shape the path', () => {
    const t = flyoverTimeline(
      [stop('a', 0, 0, '2027-01-01T10:00', undefined), stop('b', 10, 0, '2027-01-03T10:00', 'ship')],
      [{ lng: 5, lat: 2, at: '2027-01-02T08:00:00' }, { lng: 50, lat: 50, at: '2027-01-05T08:00:00' }, { lng: 1, lat: 1, at: '' }],
    );
    expect(t?.legs[0].path).toEqual([[0, 0], [5, 2], [10, 0]]);
  });

  it('a walk around a flight leaves out photos from the other side', () => {
    const [saoPaulo, buenosAires] = [[-46.63, -23.55], [-58.38, -34.6]] as const;
    const stops = [
      stop('sp1', ...saoPaulo, '2027-01-02T09:00'), stop('sp2', -46.65, -23.56, '2027-01-03T12:00', 'foot'),
      stop('ba1', ...buenosAires, '2027-01-03T12:00', 'plane'), stop('ba2', -58.37, -34.61, '2027-01-04T12:00', 'foot'),
    ];
    const t = flyoverTimeline(stops, [
      { lng: -58.4, lat: -34.6, at: '2027-01-03T11:00' }, // already in Buenos Aires, but dated before sp2
      { lng: -46.7, lat: -23.5, at: '2027-01-03T14:00' }, // still in São Paulo, but dated after ba1
      { lng: -58.36, lat: -34.63, at: '2027-01-04T09:00' },
    ]);
    expect(t?.legs[0].path).toEqual([[...saoPaulo], [-46.65, -23.56]]);
    expect(t?.legs[1].transport).toBe('plane');
    expect(t?.legs[2].path).toEqual([[...buenosAires], [-58.36, -34.63], [-58.37, -34.61]]);
  });

  it('a round trip by ship after a flight keeps its far photos', () => {
    const t = flyoverTimeline(
      [stop('ba', -58.38, -34.6, '2027-01-04T12:00'), stop('ush1', -68.3, -54.8, '2027-01-05T12:00', 'plane'), stop('ush2', -68.3, -54.8, '2027-01-15T12:00', 'ship')],
      [{ lng: -60.6, lat: -63, at: '2027-01-10T09:00' }],
    );
    expect(t?.legs[1].path).toHaveLength(3);
  });

  it('plane legs are great-circle arcs', () => {
    const t = flyoverTimeline([stop('zrh', 8.55, 47.46, '2027-01-05T10:00'), stop('gru', -46.47, -23.43, '2027-01-06T06:00', 'plane')], []);
    const path = t?.legs[0].path ?? [];
    expect(path.length).toBeGreaterThan(10);
    expect(path[0]).toEqual([8.55, 47.46]);
    expect(path[path.length - 1][0]).toBeCloseTo(-46.47, 6);
    expect(path[path.length - 1][1]).toBeCloseTo(-23.43, 6);
  });

  it('arc crosses 180°', () => {
    const arc = greatCircle([170, -40], [-170, -40], 20);
    for (let i = 1; i < arc.length; i++) expect(Math.abs(arc[i][0] - arc[i - 1][0])).toBeLessThan(5); // continuous, the short way
    expect(arc[arc.length - 1][0]).toBeCloseTo(190, 6); // unwrapped east of 180
  });

  it('legs share the time evenly', () => {
    const stops = (n: number) => Array.from({ length: n }, (_, i) => stop(`s${i}`, i, 0, `2027-01-${String(1 + Math.floor(i / 3)).padStart(2, '0')}T${String(8 + (i % 3)).padStart(2, '0')}:00`));
    expect(flyoverTimeline(stops(10), [])?.legs.every((l) => l.durationMs === 4000)).toBe(true);
    expect(flyoverTimeline(stops(60), [])?.legs[0].durationMs).toBe(Math.round(100_000 / 59));
  });

  it('long trips stay within two minutes', () => {
    const many = Array.from({ length: 200 }, (_, i) => stop(`s${i}`, i % 50, 0, `2027-01-01T00:${String(i).padStart(3, '0')}`));
    const t = flyoverTimeline(many, []);
    expect(t?.totalMs).toBeLessThanOrEqual(125_000);
    expect(t?.totalMs).toBe(OPENING_MS + CLOSING_MS + (t?.legs.reduce((n, l) => n + l.durationMs, 0) ?? 0));
  });

  it('a footprint time becomes a sortable timestamp', () => {
    expect(stopTime('20270114', '09:30')).toBe('2027-01-14T09:30');
    expect(stopTime('20270114', '')).toBe('2027-01-14T12:00');
    expect(stopTime('', '09:30')).toBe('');
  });

  it('the journal gives stops with a position and its first photo as thumbnail', () => {
    const fp = (key: string, lat?: number, imageKeys: string[] = []): FootprintView => ({
      key, journalKey: 'j1', plannedStopKey: '', title: key, placeName: '', date: '20270114', time: '09:00', latitude: lat, longitude: lat, publishState: 'published',
      transport: 'ship', hlcs: {}, lostValues: [], sections: [{ key: `b${key}`, type: 'album', title: '', htmlContent: '', properties: { images: imageKeys.map((label) => ({ label })) }, authorKey: 'bruno', order: 'V', hlcs: {}, conflict: false }],
    });
    const img = (key: string, lat?: number): ImageView => ({ key, authorKey: 'bruno', takenAt: '2027-01-14T08:00:00', latitude: lat, longitude: lat, width: 1, height: 1, path2048: `p/${key}-2048.jpg`, path400: `p/${key}-400.jpg`, localIdentifier: '' });
    const { stops, points } = flyoverInputOf([fp('a', -60, ['i1']), fp('nowhere'), fp('b', -61, ['missing'])], new Map([['i1', img('i1', -60.5)], ['i2', img('i2')]]), (p) => (p ? `url:${p}` : ''));
    expect(stops.map((s) => [s.key, s.thumb, s.at, s.transport])).toEqual([['a', 'url:p/i1-400.jpg', '2027-01-14T09:00', 'ship'], ['b', undefined, '2027-01-14T09:00', 'ship']]);
    expect(points).toEqual([{ lat: -60.5, lng: -60.5, at: '2027-01-14T08:00:00' }]);
  });

  it('video clips are neither points nor thumbnails', () => {
    const fp: FootprintView = {
      key: 'a', journalKey: 'j1', plannedStopKey: '', title: 'a', placeName: '', date: '20270114', time: '09:00', latitude: -60, longitude: -60, publishState: 'published',
      transport: 'ship', hlcs: {}, lostValues: [], sections: [{ key: 'b', type: 'video', title: '', htmlContent: '', properties: { clips: [{ label: 'v1' }] }, authorKey: 'bruno', order: 'V', hlcs: {}, conflict: false }],
    };
    const clip: ImageView = { key: 'v1', authorKey: 'bruno', takenAt: '2027-01-14T08:00:00', latitude: -60.5, longitude: -60.5, width: 1, height: 1, path2048: 'p/v1-2048.jpg', path400: 'p/v1-400.jpg', localIdentifier: '', videoPath: 'p/v1-video.mp4' };
    const { stops, points } = flyoverInputOf([fp], new Map([['v1', clip]]), (p) => (p ? `url:${p}` : ''));
    expect(stops[0].thumb).toBeUndefined();
    expect(points).toEqual([]);
  });
});

describe('journal flyover timeline with the plan ahead (1.234)', () => {
  const plan = (n: number) => Array.from({ length: n }, (_, i) => stop(`p${i}`, 10 + i, 1, ''));
  it('a plan-only timeline starts at plan stop 1 and every leg is planned', () => {
    const t = flyoverTimeline([], [], plan(3));
    expect(t?.start.key).toBe('p0');
    expect(t?.startPlanned).toBe(true);
    expect(t?.legs.map((l) => [l.to.key, l.planned])).toEqual([['p1', true], ['p2', true]]);
  });
  it('the plan continues from the last real stop, real legs first', () => {
    const t = flyoverTimeline([stop('a', 0, 0, '2027-01-01T10:00'), stop('b', 1, 0, '2027-01-02T10:00')], [], plan(2));
    expect(t?.start.key).toBe('a');
    expect(t?.startPlanned).toBeUndefined();
    expect(t?.legs.map((l) => [l.to.key, !!l.planned])).toEqual([['b', false], ['p0', true], ['p1', true]]);
    expect(t?.legs[1].path[0]).toEqual([1, 0]);
  });
  it('one real stop and a plan of one still make a leg', () => {
    expect(flyoverTimeline([stop('a', 0, 0, '2027-01-01T10:00')], [], plan(1))?.legs.length).toBe(1);
  });
  it('a plan leg takes the minimum leg time', () => {
    const t = flyoverTimeline([], [], plan(3));
    expect(t?.legs[0].durationMs).toBe(800);
  });
  it('the whole flight stays within two minutes with 200 planned stops after 100 real ones', () => {
    const real = Array.from({ length: 100 }, (_, i) => stop(`s${i}`, i, 0, `2027-01-01T10:${String(i % 60).padStart(2, '0')}`));
    const t = flyoverTimeline(real, [], plan(200));
    expect(t?.totalMs).toBeLessThanOrEqual(125_000);
    expect(OPENING_MS + CLOSING_MS + (t?.legs ?? []).reduce((sum, l) => sum + l.durationMs, 0)).toBeLessThanOrEqual(125_000);
  });
});

describe('sameFlight', () => {
  const planStop = { key: 'p', lat: -54, lng: -36, label: 'Grytviken', detail: '12. Januar', skipped: false };
  const plan = { behind: [] as [number, number][], ahead: [[-60, -63], [-36, -54]] as [number, number][], stops: [planStop] };
  const flight = (stops: FlyStop[], points: { lng: number; lat: number; at: string }[] = []) => ({ timeline: flyoverTimeline(stops, points), plan });
  const a = { ...stop('a', -68, -54, '2027-01-08T10:00'), thumb: 'https://img.test/a.jpg?expires=1&s=x' };
  const b = stop('b', -60, -63, '2027-01-10T09:00', 'ship');
  const c = stop('c', -58, -62, '2027-01-11T09:00', 'ship');

  it('is the same after a reload with the same content', () => {
    expect(sameFlight(flight([a, b]), structuredClone(flight([a, b])))).toBe(true);
  });

  it('is the same with new signatures, and another one with another photo', () => {
    expect(sameFlight(flight([a, b]), flight([{ ...a, thumb: 'https://img.test/a.jpg?expires=2&s=y' }, b]))).toBe(true);
    expect(sameFlight(flight([a, b]), flight([{ ...a, thumb: 'https://img.test/other.jpg?expires=1&s=x' }, b]))).toBe(false);
  });

  it('is another one when a footprint is added, removed, moved or renamed', () => {
    const old = flight([a, b]);
    expect(sameFlight(old, flight([a, b, c]))).toBe(false);
    expect(sameFlight(flight([a, b, c]), old)).toBe(false);
    expect(sameFlight(old, flight([a, { ...b, lat: -64 }]))).toBe(false);
    expect(sameFlight(old, flight([a, { ...b, title: 'Neko Harbour' }]))).toBe(false);
  });

  it('is another one when the route between two footprints changes', () => {
    expect(sameFlight(flight([a, b]), flight([a, b], [{ lng: -64, lat: -58, at: '2027-01-09T08:00' }]))).toBe(false);
  });

  it('compares what the map draws of the plan, not the text of the card', () => {
    const old = flight([a, b]);
    const withStop = (change: object) => ({ ...old, plan: { ...plan, stops: [{ ...planStop, ...change }] } });
    expect(sameFlight(old, withStop({ detail: '13. Januar' }))).toBe(true);
    expect(sameFlight(old, withStop({ skipped: true }))).toBe(false);
    expect(sameFlight(old, withStop({ label: 'Leith Harbour' }))).toBe(false);
    expect(sameFlight(old, { ...old, plan: { ...plan, ahead: [] } })).toBe(false);
  });
});
