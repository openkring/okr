import { describe, expect, it } from 'vitest';
import { formatLatLng, icebergAreaOf, icebergOfResource, icebergSnapshotOf, parseStoredIcebergs, trackMonthLabels, unwrapTrack } from './journal-iceberg.util';

const D15A = {
  type: 'iceberg', name: 'D15A', length: 94.5, width: 40.7, imageUrl: 'tenant/bkg/resource/iceberg-d15a/image/d15a.png',
  data: [{ key: 'areaKm2', value: 3037.5 }],
  positions: [
    { at: '20261218', lat: -66.63, lng: 81.92 },
    { at: '20221014', lat: -66.63, lng: 81.9 },
    { at: 'bad', lat: 1, lng: 2 },
  ],
};

describe('icebergOfResource', () => {
  it('takes the newest position as current and the oldest as first seen', () => {
    const i = icebergOfResource('iceberg-d15a', D15A);
    expect(i).toEqual({
      key: 'iceberg-d15a', name: 'D15A', lat: -66.63, lng: 81.92, seenAt: '20261218', firstSeenAt: '20221014',
      lengthKm: 94.5, widthKm: 40.7, areaKm2: 3037.5, imageUrl: 'tenant/bkg/resource/iceberg-d15a/image/d15a.png',
      positions: [{ at: '20221014', lat: -66.63, lng: 81.9 }, { at: '20261218', lat: -66.63, lng: 81.92 }],
    });
  });

  it('skips other types, archived icebergs and icebergs without a position', () => {
    expect(icebergOfResource('x', { ...D15A, type: 'rboat' })).toBeUndefined();
    expect(icebergOfResource('x', { ...D15A, isArchived: true })).toBeUndefined();
    expect(icebergOfResource('x', { ...D15A, positions: [] })).toBeUndefined();
  });

  it('reads a legacy document without area, picture or size as 0 / empty', () => {
    const i = icebergOfResource('x', { type: 'iceberg', name: 'B51', positions: [{ at: '20261218', lat: -60, lng: -40 }] });
    expect([i?.areaKm2, i?.imageUrl, i?.lengthKm]).toEqual([0, '', 0]);
  });
});

describe('icebergAreaOf', () => {
  it('finds the area entry, else 0', () => {
    expect(icebergAreaOf([{ key: 'other', value: 1 }, { key: 'areaKm2', value: 12.5 }])).toBe(12.5);
    expect(icebergAreaOf(undefined)).toBe(0);
    expect(icebergAreaOf([{ key: 'areaKm2', value: 'abc' }])).toBe(0);
  });
});

describe('icebergSnapshotOf', () => {
  it('sorts by name and dates the snapshot by the newest observation', () => {
    const snap = icebergSnapshotOf([
      { key: 'iceberg-d15a', data: D15A },
      { key: 'iceberg-a81', data: { type: 'iceberg', name: 'A81', positions: [{ at: '20261211', lat: -52, lng: -37 }] } },
    ]);
    expect(snap.icebergs.map((i) => i.name)).toEqual(['A81', 'D15A']);
    expect(snap.revisedAt).toBe('20261218');
  });
});

describe('parseStoredIcebergs', () => {
  it('reads back a stored snapshot', () => {
    const snap = icebergSnapshotOf([{ key: 'iceberg-d15a', data: D15A }]);
    expect(parseStoredIcebergs(JSON.stringify(snap))).toEqual(snap);
  });

  it('drops icebergs of the old BYU format (no key, no track)', () => {
    const raw = JSON.stringify({ revisedAt: '20261023', icebergs: [{ name: 'A81', lat: -54.8, lng: -38.3, seenAt: '20261022' }] });
    expect(parseStoredIcebergs(raw)?.icebergs).toEqual([]);
  });

  it('returns undefined for missing or damaged storage', () => {
    expect(parseStoredIcebergs(null)).toBeUndefined();
    expect(parseStoredIcebergs('{oops')).toBeUndefined();
    expect(parseStoredIcebergs('{}')).toBeUndefined();
  });
});

describe('formatLatLng', () => {
  it('writes hemispheres instead of signs', () => {
    expect(formatLatLng(-66.63, 81.92)).toBe('66.63° S, 81.92° E');
    expect(formatLatLng(-52.6, -37.391)).toBe('52.60° S, 37.39° W');
  });
});

describe('unwrapTrack', () => {
  it('keeps a track across the date line continuous, both ways', () => {
    const track = [{ at: '1', lat: -70, lng: 179 }, { at: '2', lat: -70, lng: -179 }, { at: '3', lat: -70, lng: 178 }];
    expect(unwrapTrack(track).map((p) => p.lng)).toEqual([179, 181, 178]);
    expect(unwrapTrack([{ at: '1', lat: 0, lng: -179 }, { at: '2', lat: 0, lng: 179 }]).map((p) => p.lng)).toEqual([-179, -181]);
  });

  it('leaves an ordinary track as it is', () => {
    const track = [{ at: '1', lat: -60, lng: -40 }, { at: '2', lat: -59, lng: -38 }];
    expect(unwrapTrack(track)).toEqual(track);
  });
});

describe('trackMonthLabels', () => {
  const at = (d: string) => ({ at: d, lat: -66, lng: 80 });

  it('labels the first report of every month as MM/YYYY', () => {
    const labels = trackMonthLabels([at('20250405'), at('20250412'), at('20250503'), at('20250510'), at('20250607')]);
    expect([...labels]).toEqual([[0, '04/2025'], [2, '05/2025'], [4, '06/2025']]);
  });

  it('labels every n-th month of a long track, and always the last month', () => {
    const months = Array.from({ length: 10 }, (_, m) => at(`2025${String(m + 1).padStart(2, '0')}01`));
    expect([...trackMonthLabels(months, 4).values()]).toEqual(['01/2025', '04/2025', '07/2025', '10/2025']);
    expect([...trackMonthLabels(months.slice(0, 9), 4).values()]).toEqual(['01/2025', '04/2025', '07/2025', '09/2025']);
  });

  it('returns no label for an empty track', () => {
    expect(trackMonthLabels([]).size).toBe(0);
  });
});
