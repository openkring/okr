import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import type { SectionDoc } from '@okr/cms-website-render';

import { loadSectionLocations } from './location-content';

type Doc = Record<string, unknown>;

function fakeDb(data: Record<string, Doc>) {
  const reads: string[] = [];
  const db = {
    collection: (c: string) => ({ doc: (id: string) => ({ path: `${c}/${id}`, id }) }),
    getAll: async (...refs: { path: string; id: string }[]) => {
      reads.push(...refs.map((r) => r.path));
      return refs.map((r) => ({ id: r.id, data: () => data[r.path] }));
    },
  } as unknown as Firestore;
  return { db, reads };
}

const zoomHero = (key: string) => ({ type: 'hero', properties: { variant: 'zoom', zoom: { locationKey: key } } }) as unknown as SectionDoc;
const mapSection = (key: string) => ({ type: 'map', properties: { centerLocationKey: key } }) as unknown as SectionDoc;
const loc = (extra: Doc = {}): Doc => ({
  name: 'Haus', latitude: 46.67, longitude: 8.74, tenants: ['sc7'], isArchived: false,
  address: 'Geheimstrasse 1', notes: 'privat', what3words: 'a.b.c', properties: { x: 1 }, ...extra,
});

describe('loadSectionLocations (spec 1.216 §4.3)', () => {
  it('returns exactly name, latitude and longitude', async () => {
    const { db } = fakeDb({ 'locations/l1': loc() });
    const out = await loadSectionLocations(db, [zoomHero('l1')], ['sc7']);
    expect(out.get('l1')).toEqual({ name: 'Haus', latitude: 46.67, longitude: 8.74 });
    expect(JSON.stringify([...out.values()])).not.toMatch(/Geheim|privat|a\.b\.c/);
  });

  it('drops archived and foreign-tenant Locations', async () => {
    const { db } = fakeDb({
      'locations/arch': loc({ isArchived: true }),
      'locations/foreign': loc({ tenants: ['other'] }),
      'locations/shared': loc({ tenants: ['other', 'sc7'] }),
    });
    const out = await loadSectionLocations(db, [zoomHero('arch'), mapSection('foreign'), mapSection('shared')], ['sc7']);
    expect([...out.keys()]).toEqual(['shared']);
  });

  it('drops a Location without a usable position', async () => {
    const { db } = fakeDb({ 'locations/a': loc({ latitude: 'x' }), 'locations/b': loc({ longitude: 400 }), 'locations/c': loc({ latitude: undefined }) });
    expect((await loadSectionLocations(db, [mapSection('a'), mapSection('b'), mapSection('c')], ['sc7'])).size).toBe(0);
  });

  it('drops a Location at exactly 0/0 (an unset position)', async () => {
    const { db } = fakeDb({ 'locations/a': loc({ latitude: 0, longitude: 0 }) });
    expect((await loadSectionLocations(db, [mapSection('a')], ['sc7'])).size).toBe(0);
  });

  it('reads nothing for sections without a link, and each Location once', async () => {
    const none = fakeDb({});
    const plain = [{ type: 'hero', properties: {} }, { type: 'map', properties: {} }, { type: 'article' }, undefined] as unknown as SectionDoc[];
    expect((await loadSectionLocations(none.db, plain, ['sc7'])).size).toBe(0);
    expect(none.reads).toEqual([]);
    const some = fakeDb({ 'locations/l1': loc() });
    await loadSectionLocations(some.db, [zoomHero('l1'), mapSection('l1')], ['sc7']);
    expect(some.reads).toEqual(['locations/l1']);
  });
});
