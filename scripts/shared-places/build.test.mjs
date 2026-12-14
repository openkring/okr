import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CANTON_NAMES,
  DESTATIS_TO_ADMIN1,
  buildSharedRows,
  keepCity,
  localitySlug,
  normalizeLocalityName,
  placeName,
  unmatchedTowns,
  withAddressPath,
  withIndexText,
} from './build.logic.mjs';

const here = dirname(fileURLToPath(import.meta.url));

// ---- small hand-written sources ---------------------------------------------------------------------------------
const muni = (bfsNr, name, canton, districtNr, districtName, suffix = '') => ({
  bfsNr, name, officialName: suffix ? `${name} (${suffix})` : name, canton, districtNr, districtName,
});
const ort = (name, plz, bfsNr, areaShare, lat = 47, lng = 8) => ({ name, plz, bfsNr, areaShare, lat, lng });
const city = (geonameid, name, countryCode, admin1, population, extra = {}) => ({
  geonameid, name, asciiName: name, countryCode, admin1, featureCode: 'PPL', population, lat: 50, lng: 10, elevation: null, alternates: [], ...extra,
});
const dest = (ags, name, kreis, kreisName, land = '09', landName = 'Bayern') => ({ ags, name, officialName: name, kreis, kreisName, land, landName });
const at = (gkz, name, bezirkName, land, landName) => ({ gkz, name, bezirk: gkz.slice(0, 3), bezirkName, land, landName });

function sources() {
  return {
    bfsMunicipalities: [
      muni(154, 'Küsnacht', 'ZH', 107, 'Bezirk Meilen', 'ZH'),
      muni(158, 'Stäfa', 'ZH', 107, 'Bezirk Meilen'),
      muni(1631, 'Glarus Süd', 'GL', 800, 'Kanton Glarus'),
      muni(5586, 'Lausanne', 'VD', 2200, 'District de Lausanne'),
      muni(2455, 'Lüterkofen-Ichertswil', 'SO', 1103, 'Bezirk Bucheggberg'),
    ],
    bfsMutations: [
      { oldBfsNr: 1603, oldName: 'Elm', newBfsNr: 1631, date: '2011-01-01' },
      { oldBfsNr: 1608, oldName: 'Linthal', newBfsNr: 1631, date: '2011-01-01' },
      { oldBfsNr: 1612, oldName: 'Schwanden (GL)', newBfsNr: 1631, date: '2011-01-01' },
      { oldBfsNr: 9001, oldName: 'Oberdorf', newBfsNr: 9002, date: '2000-01-01' }, // A -> B, then B -> C
      { oldBfsNr: 9002, oldName: 'Mittelstadt', newBfsNr: 1631, date: '2011-01-01' },
      { oldBfsNr: 2455, oldName: 'Lüterkofen', newBfsNr: 2455, date: '2021-01-01' }, // oldBfsNr === newBfsNr
    ],
    ortschaften: [
      ort('Küsnacht ZH', '8700', 154, 1, 47.32, 8.58),
      ort('Forch', '8127', 195, 0.69615),
      ort('Forch', '8127', 154, 0.28996, 47.33, 8.65),
      ort('Stäfa', '8712', 158, 0.9, 47.24, 8.72),
      ort('Uerikon', '8713', 158, 1, 47.26, 8.75),
      ort('Lausanne 25', '1000', 5586, 1, 46.55, 6.68),
      ort('Elm', '8767', 1631, 1, 46.92, 9.17),
      ort('Matt', '8766', 1631, 0.95, 46.93, 9.15),
      ort('Glarus Süd', '8750', 1631, 0.1, 46.9, 9.1),
    ],
    geonamesCities: [
      city(2867714, 'Munich', 'DE', '02', 1505005, { asciiName: 'Munich', alternates: ['München', 'Munchen', 'Monaco di Baviera'], elevation: 524 }),
      city(2618425, 'Copenhagen', 'DK', '18', 1153615, { alternates: ['Kobenhavn', 'København', 'Copenhague'], featureCode: 'PPLC', lat: 55.67, lng: 12.56 }),
      city(111, 'Smallville', 'FR', 'A1', 99999),
      city(112, 'Bigville', 'FR', 'A1', 100000),
      city(113, 'Tinytown', 'DE', '02', 9999),
      city(2657896, 'Zürich', 'CH', 'ZH', 402762, { asciiName: 'Zuerich', elevation: 429 }),
      city(2661552, 'Bern', 'CH', 'BE', 133883, { featureCode: 'PPLC', lat: 46.95, lng: 7.45 }),
      city(2778067, 'Graz', 'AT', '06', 288000),
      city(2778068, 'Innsbruck', 'AT', '07', 132000),
      city(2778069, 'Kufstein', 'AT', '07', 19000),
      city(2778070, 'Starnberg', 'DE', '02', 24000),
      city(2778071, 'Nowhere-on-Sea', 'DE', '02', 15000),
      city(3042030, 'Vaduz', 'LI', '', 5400, { featureCode: 'PPLC', lat: 47.14, lng: 9.52 }),
    ],
    alternateNames: new Map([
      [2867714, new Map([['de', 'München'], ['en', 'Munich'], ['it', 'Monaco di Baviera']])],
      [2657896, new Map([['en', 'Zurich'], ['it', 'Zurigo']])],
    ]),
    admin1: new Map([
      ['DK.18', { key: 'DK.18', countryCode: 'DK', code: '18', name: 'Capital Region', asciiName: 'Capital Region', geonameid: 6418538 }],
      ['FR.A1', { key: 'FR.A1', countryCode: 'FR', code: 'A1', name: 'Grand Est', asciiName: 'Grand Est', geonameid: 1 }],
      ['DE.02', { key: 'DE.02', countryCode: 'DE', code: '02', name: 'Bavaria', asciiName: 'Bavaria', geonameid: 2951839 }],
    ]),
    countryInfo: new Map([
      ['CH', { iso: 'CH', name: 'Switzerland', capital: 'Bern', continent: 'EU', geonameid: 2658434 }],
      ['LI', { iso: 'LI', name: 'Liechtenstein', capital: 'Vaduz', continent: 'EU', geonameid: 3042058 }],
      ['DE', { iso: 'DE', name: 'Germany', capital: 'Berlin', continent: 'EU', geonameid: 2921044 }],
      ['AT', { iso: 'AT', name: 'Austria', capital: 'Vienna', continent: 'EU', geonameid: 2782113 }],
      ['DK', { iso: 'DK', name: 'Denmark', capital: 'Copenhagen', continent: 'EU', geonameid: 2623032 }],
      ['FR', { iso: 'FR', name: 'France', capital: 'Paris', continent: 'EU', geonameid: 3017382 }],
      ['AQ', { iso: 'AQ', name: 'Antarctica', capital: '', continent: 'AN', geonameid: 6697173 }],
    ]),
    destatis: [
      dest('09162000', 'München', '09162', 'München'), // kreisfreie Stadt: no «Landkreis»
      dest('09188000', 'Starnberg', '09188', 'Landkreis Starnberg'),
      dest('09188001', 'Gauting', '09188', 'Landkreis Starnberg'),
    ],
    statistikAustria: [
      at('70101', 'Innsbruck', 'Innsbruck-Stadt', '07', 'Tirol'),
      at('70701', 'Kufstein', 'Kufstein', '07', 'Tirol'),
      at('70702', 'Wörgl', 'Kufstein', '07', 'Tirol'),
      at('60101', 'Graz', 'Graz(Stadt)', '06', 'Steiermark'),
    ],
  };
}

const rowsOf = (s = sources()) => buildSharedRows(s);
const byKey = (rows) => new Map(rows.map((r) => [r.okey, r]));
const prop = (row, key) => row.properties.find((p) => p.key === key)?.value;

// ---- small pure functions ---------------------------------------------------------------------------------------
test('keepCity: 100,000 everywhere, 10,000 in DE and AT', () => {
  assert.equal(keepCity('DE', 12000), true);
  assert.equal(keepCity('AT', 10000), true);
  assert.equal(keepCity('DE', 9999), false);
  assert.equal(keepCity('FR', 99999), false);
  assert.equal(keepCity('FR', 100000), true);
});
test('localitySlug: lower-case ASCII separated by -', () => {
  assert.equal(localitySlug('Elm'), 'elm');
  assert.equal(localitySlug('Môtiers'), 'motiers');
  assert.equal(localitySlug('Lüterkofen'), 'luterkofen');
  assert.equal(localitySlug('Les Bois / Le Noirmont'), 'les-bois-le-noirmont');
});
test('placeName: local name for CH/LI/DE/AT below country level, else English', () => {
  const r = (type) => ({ type, localName: 'München', englishName: 'Munich' });
  assert.equal(placeName(r('city'), 'DE'), 'München');
  assert.equal(placeName(r('region'), 'AT'), 'München');
  assert.equal(placeName(r('country'), 'DE'), 'Munich');
  assert.equal(placeName(r('continent'), 'DE'), 'Munich');
  assert.equal(placeName({ type: 'city', localName: 'København', englishName: 'Copenhagen' }, 'DK'), 'Copenhagen');
  assert.equal(placeName({ type: 'city', localName: 'X' }, 'FR'), 'X', 'falls back to what exists');
});
test('normalizeLocalityName: strips a canton code and PLZ digits', () => {
  assert.equal(normalizeLocalityName('Küsnacht ZH'), 'Küsnacht');
  assert.equal(normalizeLocalityName('Lausanne 25'), 'Lausanne');
  assert.equal(normalizeLocalityName('Zürich 6 ZH'), 'Zürich');
  assert.equal(normalizeLocalityName('Schwanden (GL)'), 'Schwanden');
  assert.equal(normalizeLocalityName('Uerikon'), 'Uerikon');
});
test('CANTON_NAMES: equals the one libs/content/diary/util uses to link places', () => {
  const ts = readFileSync(join(here, '../../libs/content/diary/util/src/lib/diary-shared-place.util.ts'), 'utf8');
  const block = ts.slice(ts.indexOf('const CANTON_NAMES'), ts.indexOf('};', ts.indexOf('const CANTON_NAMES')));
  const app = {};
  for (const m of block.matchAll(/([A-Z]{2}):\s*\[([^\]]*)\]/g)) app[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual(CANTON_NAMES, app);
  assert.equal(CANTON_NAMES.GE[0], 'Genève');
  assert.equal(CANTON_NAMES.VS[0], 'Valais');
  assert.equal(CANTON_NAMES.FR[0], 'Freiburg');
  assert.equal(CANTON_NAMES.GR[0], 'Graubünden');
  assert.equal(CANTON_NAMES.TI[0], 'Ticino');
  const m = byKey(rowsOf());
  for (const [code, names] of Object.entries(CANTON_NAMES)) {
    const r = m.get(`rg-ch-${code.toLowerCase()}`);
    assert.equal(r.name, names[0]);
    for (const v of names.slice(1)) assert.ok(r.aliases.includes(v), `${code} alias ${v}`);
  }
});
test('DESTATIS_TO_ADMIN1: 16 Länder, Bayern 09 -> DE.02', () => {
  assert.equal(Object.keys(DESTATIS_TO_ADMIN1).length, 16);
  assert.equal(DESTATIS_TO_ADMIN1['09'].admin1, '02');
  assert.equal(new Set(Object.values(DESTATIS_TO_ADMIN1).map((v) => v.admin1)).size, 16);
});

// ---- the hierarchy ----------------------------------------------------------------------------------------------
test('Glarus has no district: its municipalities hang from rg-ch-gl', () => {
  const m = byKey(rowsOf());
  assert.equal(m.get('ch-1631').parentKey, 'rg-ch-gl');
  assert.equal([...m.keys()].filter((k) => k.startsWith('ds-ch-800')).length, 0);
  assert.equal(m.get('ch-154').parentKey, 'ds-ch-107');
  assert.equal(m.get('ds-ch-107').parentKey, 'rg-ch-zh');
  assert.equal(m.get('ds-ch-107').name, 'Bezirk Meilen');
  assert.equal(m.get('rg-ch-zh').parentKey, 'cc-ch');
  assert.equal(m.get('rg-ch-zh').name, 'Zürich');
  assert.ok(m.get('rg-ch-zh').aliases.includes('Zurich'));
  assert.equal(m.get('cc-ch').parentKey, 'ct-eu');
});
test('all 26 cantons exist, even without a municipality', () => {
  const regions = rowsOf().filter((r) => r.type === 'region' && r.okey.startsWith('rg-ch-'));
  assert.equal(regions.length, 26);
});
test('a kreisfreie Stadt is one city row under rg-de-<land>, with no ds-de row', () => {
  const m = byKey(rowsOf());
  const muc = m.get('de-09162000');
  assert.equal(muc.type, 'city');
  assert.equal(muc.parentKey, 'rg-de-02');
  assert.equal(m.has('ds-de-09162'), false);
  assert.equal(m.get('ds-de-09188').name, 'Landkreis Starnberg');
  assert.equal(m.get('ds-de-09188').parentKey, 'rg-de-02');
  assert.equal(m.get('de-09188000').parentKey, 'ds-de-09188');
  assert.equal(m.get('rg-de-02').name, 'Bayern');
  assert.equal(m.get('rg-de-02').parentKey, 'cc-de');
});
test('München keeps its local name and gets Munich as alias; Copenhagen gets København', () => {
  const m = byKey(rowsOf());
  const muc = m.get('de-09162000');
  assert.equal(muc.name, 'München');
  assert.ok(muc.aliases.includes('Munich'));
  assert.ok(muc.aliases.includes('Monaco di Baviera'));
  assert.ok(!muc.aliases.includes('München'), 'the name is not its own alias');
  const cph = m.get('gn-2618425');
  assert.equal(cph.name, 'Copenhagen');
  assert.ok(cph.aliases.includes('København'));
  assert.ok(!cph.aliases.includes('Kobenhavn'), 'ASCII transliterations stay out');
  assert.equal(cph.parentKey, 'rg-dk-18');
  assert.equal(m.get('rg-dk-18').name, 'Capital Region');
});
test('city thresholds: 100,000 in the world, 10,000 in DE and AT; Antarctica skipped', () => {
  const keys = new Set(rowsOf().map((r) => r.okey));
  assert.ok(keys.has('gn-112'));
  assert.ok(!keys.has('gn-111'));
  assert.ok(!keys.has('gn-113'));
  assert.ok(!keys.has('cc-aq') && !keys.has('ct-an'));
});
test('countries only where a city lives (plus CH, LI, DE, AT); continents only with a country', () => {
  const s = sources();
  s.countryInfo.set('JP', { iso: 'JP', name: 'Japan', capital: 'Tokyo', continent: 'AS', geonameid: 1 });
  const rows = rowsOf(s);
  const keys = new Set(rows.map((r) => r.okey));
  assert.ok(!keys.has('cc-jp') && !keys.has('ct-as'));
  assert.deepEqual(['cc-at', 'cc-ch', 'cc-de', 'cc-dk', 'cc-fr', 'cc-li'], rows.filter((r) => r.type === 'country').map((r) => r.okey).sort());
  assert.deepEqual(rows.filter((r) => r.type === 'continent').map((r) => r.okey), ['ct-eu']);
  assert.equal(byKey(rows).get('cc-dk').latitude, 55.67, 'country point = its capital');
});
test('Liechtenstein: 11 municipalities directly below the country', () => {
  const li = rowsOf().filter((r) => r.okey.startsWith('li-'));
  assert.equal(li.length, 11);
  assert.ok(li.every((r) => r.type === 'city' && r.parentKey === 'cc-li' && r.latitude > 47 && r.longitude > 9));
  assert.ok(li.find((r) => r.name === 'Vaduz'));
  assert.equal(prop(li[0], 'liNr'), li[0].okey.slice(3));
  assert.deepEqual(li.map((r) => r.okey).sort(), Array.from({ length: 11 }, (_, i) => `li-${7001 + i}`));
});
test('Austria: Bezirk row, Statutarstadt hangs from the Bundesland', () => {
  const m = byKey(rowsOf());
  assert.equal(m.get('at-70701').parentKey, 'ds-at-707');
  assert.equal(m.get('ds-at-707').parentKey, 'rg-at-07');
  assert.equal(m.get('rg-at-07').name, 'Tirol');
  assert.equal(m.get('at-70101').parentKey, 'rg-at-07', 'Innsbruck is a Statutarstadt');
  assert.equal(m.has('ds-at-701'), false);
  assert.equal(m.get('at-60101').parentKey, 'rg-at-06');
  assert.equal(prop(m.get('at-70701'), 'gkz'), '70701');
  assert.equal(m.has('at-70702'), false, 'Wörgl is not in GeoNames above 10,000');
});
test('a DE town without a register match gets no row (it may be a borough) and is reported for review', () => {
  const s = sources();
  assert.equal(rowsOf(s).some((r) => r.okey === 'gn-2778071'), false);
  assert.deepEqual(unmatchedTowns(s).map((t) => t.geonameid), [2778071]);
});
test('CH municipalities: point = the Ortschaften entry with the largest share; GeoNames adds elevation and names', () => {
  const m = byKey(rowsOf());
  const k = m.get('ch-154');
  assert.equal(k.name, 'Küsnacht');
  assert.equal(k.latitude, 47.32);
  assert.equal(k.longitude, 8.58);
  assert.equal(k.seaLevel, undefined);
  assert.equal(prop(k, 'officialName'), 'Küsnacht (ZH)');
  assert.deepEqual(k.aliases, ['Küsnacht (ZH)']);
  const bernLess = m.get('ch-1631');
  assert.equal(bernLess.latitude, 46.92, 'Elm (share 1) beats Glarus Süd (share 0.1)');
});

// ---- localities -------------------------------------------------------------------------------------------------
const localitiesOf = (rows, parent) => rows.filter((r) => r.type === 'locality' && r.parentKey === parent);
test('Glarus Süd gets Elm, Linthal, Schwanden (and Matt); the municipality name itself is no locality', () => {
  const rows = rowsOf();
  const names = localitiesOf(rows, 'ch-1631').map((r) => r.name).sort();
  assert.deepEqual(names, ['Elm', 'Linthal', 'Matt', 'Mittelstadt', 'Oberdorf', 'Schwanden']);
  assert.ok(byKey(rows).has('chl-1631-elm'));
});
test('Stäfa gets Uerikon, not Stäfa', () => {
  const names = localitiesOf(rowsOf(), 'ch-158').map((r) => r.name);
  assert.deepEqual(names, ['Uerikon']);
});
test('Küsnacht ZH and Lausanne 25 are the municipalities, not localities', () => {
  const rows = rowsOf();
  assert.deepEqual(localitiesOf(rows, 'ch-154').map((r) => r.name), ['Forch'], 'Forch belongs to Küsnacht (28.996 %) only if Maur is unknown');
  assert.deepEqual(localitiesOf(rows, 'ch-5586'), []);
});
test('an Ortschaft that spans two municipalities belongs to the one with most of it', () => {
  const s = sources();
  s.bfsMunicipalities.push(muni(195, 'Maur', 'ZH', 107, 'Bezirk Meilen'));
  const rows = rowsOf(s);
  assert.deepEqual(localitiesOf(rows, 'ch-195').map((r) => r.name), ['Forch']);
  assert.deepEqual(localitiesOf(rows, 'ch-154'), []);
});
test('a former municipality locality carries its old number; chains end at today\'s municipality', () => {
  const m = byKey(rowsOf());
  const elm = m.get('chl-1631-elm');
  assert.equal(prop(elm, 'bfsNr'), '1603');
  assert.equal(elm.type, 'locality');
  assert.equal(elm.latitude, 46.92, 'point of the Ortschaft Elm');
  assert.equal(prop(m.get('chl-1631-oberdorf'), 'bfsNr'), '9001', 'A -> B -> C lands in C');
  assert.equal(prop(m.get('chl-1631-mittelstadt'), 'bfsNr'), '9002');
  assert.equal(m.get('chl-1631-schwanden').name, 'Schwanden', 'the canton suffix is dropped');
  assert.equal(prop(m.get('chl-1631-matt'), 'bfsNr'), undefined);
  assert.equal(prop(m.get('chl-1631-matt'), 'plz'), '8766');
});
test('oldBfsNr === newBfsNr (Lüterkofen 2455): keyed by the municipality and the slug, never by the old number alone', () => {
  const m = byKey(rowsOf());
  const l = m.get('chl-2455-luterkofen');
  assert.equal(l.name, 'Lüterkofen');
  assert.equal(l.parentKey, 'ch-2455');
  assert.equal(prop(l, 'bfsNr'), '2455');
  assert.equal(new Set(rowsOf().map((r) => r.okey)).size, rowsOf().length, 'every okey is unique');
});
test('a former municipality that is also an Ortschaft is one locality', () => {
  const rows = rowsOf().filter((r) => r.okey === 'chl-1631-elm');
  assert.equal(rows.length, 1);
  assert.equal(prop(rows[0], 'plz'), '8767');
});

// ---- invariants -------------------------------------------------------------------------------------------------
test('every row reaches a ct- row through its parentKey chain; no dangling parent', () => {
  const rows = rowsOf();
  const m = byKey(rows);
  for (const r of rows) {
    let cur = r;
    let hops = 0;
    while (cur.parentKey) {
      cur = m.get(cur.parentKey);
      assert.ok(cur, `${r.okey}: parent missing`);
      assert.ok(++hops < 8, `${r.okey}: loop`);
    }
    assert.ok(cur.okey.startsWith('ct-'), `${r.okey} ends at ${cur.okey}`);
  }
});
test('withAddressPath: the path upward without the continent and the row itself', () => {
  const m = byKey(rowsOf());
  assert.equal(m.get('chl-1631-elm').address, 'Glarus Süd, Glarus, Switzerland');
  assert.equal(m.get('ch-154').address, 'Bezirk Meilen, Zürich, Switzerland');
  assert.equal(m.get('ch-1631').address, 'Glarus, Switzerland');
  assert.equal(m.get('cc-ch').address, 'Europe');
  assert.equal(m.get('ct-eu').address, '');
  assert.equal(withAddressPath([{ okey: 'a', parentKey: 'b', name: 'A', type: 'city' }, { okey: 'b', parentKey: '', name: 'B', type: 'country' }])[0].address, 'B');
});
test('withIndexText: n:<name> a:<aliases>', () => {
  assert.equal(withIndexText({ name: 'München', aliases: ['Munich', 'Monaco'] }).index, 'n:München a:Munich Monaco');
  assert.equal(withIndexText({ name: 'Elm', aliases: [] }).index, 'n:Elm a:');
  assert.ok(rowsOf().every((r) => r.index.startsWith(`n:${r.name}`)));
});
test('properties per level, exactly the keys of spec §6.3', () => {
  const m = byKey(rowsOf());
  const keys = (k) => m.get(k).properties.map((p) => p.key).sort();
  assert.deepEqual(keys('ct-eu'), []);
  assert.deepEqual(keys('cc-ch'), ['geonameid', 'iso3166_1']);
  assert.equal(prop(m.get('cc-ch'), 'iso3166_1'), 'CH');
  assert.deepEqual(keys('rg-ch-zh'), ['iso3166_2']);
  assert.equal(prop(m.get('rg-ch-zh'), 'iso3166_2'), 'CH-ZH');
  assert.equal(prop(m.get('rg-de-02'), 'iso3166_2'), 'DE-BY');
  assert.equal(prop(m.get('rg-at-07'), 'iso3166_2'), 'AT-7');
  assert.deepEqual(keys('ds-ch-107'), ['bfsDistrictNr']);
  assert.deepEqual(keys('ds-de-09188'), ['ags']);
  assert.equal(prop(m.get('ds-de-09188'), 'ags'), '09188');
  assert.deepEqual(keys('ds-at-707'), ['gkz']);
  assert.deepEqual(keys('ch-154'), ['bfsNr', 'canton', 'officialName']);
  assert.deepEqual(keys('ch-1631'), ['bfsNr', 'canton', 'officialName']);
  assert.deepEqual(keys('de-09162000'), ['ags', 'geonameid', 'officialName', 'population']);
  assert.deepEqual(keys('at-70701'), ['geonameid', 'gkz', 'population']);
  assert.deepEqual(keys('gn-2618425'), ['geonameid', 'population']);
  assert.deepEqual(keys('chl-1631-elm'), ['bfsNr', 'canton', 'plz']);
  assert.deepEqual(keys('chl-1631-matt'), ['canton', 'plz']);
  assert.ok(m.get('ch-154').properties.every((p) => typeof p.value === 'string'));
});
test('SharedRow shape: every row carries all fields', () => {
  for (const r of rowsOf()) {
    for (const f of ['okey', 'type', 'parentKey', 'name', 'address', 'aliases', 'properties', 'index']) assert.ok(f in r, `${r.okey} lacks ${f}`);
    assert.ok(Array.isArray(r.aliases) && Array.isArray(r.properties));
  }
});
test('DE join: two register municipalities of one name -> the Stadt wins; a bilingual name matches its first part', () => {
  const s = sources();
  s.geonamesCities.push(city(900, 'Fürth', 'DE', '02', 132036), city(901, 'Cottbus', 'DE', '11', 84754));
  s.destatis.push(
    dest('09563000', 'Fürth', '09563', 'Fürth'),
    dest('09999001', 'Fürth', '09999', 'Landkreis Dorf'),
    dest('09999002', 'Dorfen', '09999', 'Landkreis Dorf'),
    { ...dest('12052000', 'Cottbus/Chóśebuz', '12052', 'Cottbus/Chóśebuz', '12', 'Brandenburg'), officialName: 'Cottbus/Chóśebuz, Stadt' },
  );
  const keys = new Set(rowsOf(s).map((r) => r.okey));
  assert.ok(keys.has('de-09563000'));
  assert.ok(!keys.has('de-09999001'));
  assert.ok(keys.has('de-12052000'));
});

// ---- fix round 1 -----------------------------------------------------------------------------------------------
import { parseBfsMutations, parseBfsRenumberings } from './parse.logic.mjs';
import { unresolvedLocalities } from './build.logic.mjs';

test('parseBfsRenumberings: same name, new number (real rows); swaps and mergers stay out', () => {
  const csv = readFileSync(join(here, 'fixtures/bfs-renumberings.csv'), 'utf8');
  const r = parseBfsRenumberings(csv);
  assert.ok(r.find((x) => x.oldBfsNr === 3378 && x.newBfsNr === 3396 && x.date === '2023-01-01'));
  assert.ok(r.find((x) => x.oldBfsNr === 2805 && x.newBfsNr === 2764));
  assert.equal(r.find((x) => x.oldBfsNr === 3951 || x.oldBfsNr === 3953), undefined, 'Fläsch/Maienfeld swap');
  assert.equal(r.find((x) => x.oldBfsNr === 3371), undefined, 'a merger is no renumbering');
});
test('Neckertal chain: Brunnadern -> 3378 -> (renumbered) 3396; Biel (BL) -> 2805 -> 2764; real fixture rows', () => {
  const csv = readFileSync(join(here, 'fixtures/bfs-renumberings.csv'), 'utf8');
  const s = {
    bfsMunicipalities: [muni(3396, 'Neckertal', 'SG', 1721, 'Wahlkreis Toggenburg'), muni(2764, 'Biel-Benken', 'BL', 1301, 'Bezirk Arlesheim', 'BL')],
    bfsMutations: parseBfsMutations(csv),
    bfsRenumberings: parseBfsRenumberings(csv),
  };
  const rows = buildSharedRows(s);
  const keys = new Set(rows.map((r) => r.okey));
  for (const k of ['chl-3396-brunnadern', 'chl-3396-st-peterzell', 'chl-3396-mogelsberg', 'chl-2764-biel', 'chl-2764-benken']) assert.ok(keys.has(k), k);
  assert.deepEqual(unresolvedLocalities(s), []);
  const m = byKey(rows);
  assert.equal(prop(m.get('chl-3396-brunnadern'), 'bfsNr'), '3371');
  assert.equal(prop(m.get('chl-2764-benken'), 'bfsNr'), '2804');
});
test('a chain that ends at no current municipality is reported, not skipped silently', () => {
  const s = sources();
  s.bfsMutations.push({ oldBfsNr: 8001, oldName: 'Verschwunden', newBfsNr: 8002, date: '1990-01-01' });
  assert.deepEqual(unresolvedLocalities(s).map((u) => [u.oldBfsNr, u.oldName, u.endsAt]), [[8001, 'Verschwunden', 8002]]);
  assert.deepEqual(unresolvedLocalities(sources()), []);
});
test('okeys and points do not depend on the input order, also on equal shares', () => {
  const s = sources();
  s.bfsMunicipalities.push(muni(433, 'Cormoret', 'BE', 247, 'Verwaltungskreis Jura bernois'), muni(434, 'Courtelary', 'BE', 247, 'Verwaltungskreis Jura bernois'));
  s.ortschaften.push(ort('Montagne de Courtelary', '2608', 433, 0.4, 47.1, 7.0), ort('Montagne de Courtelary', '2608', 434, 0.4, 47.2, 7.1), ort('Lucelle', '2807', 434, 0.5, 47.3, 7.2), ort('Lucelle', '2807', 433, 0.5, 47.4, 7.3));
  s.bfsMutations.push({ oldBfsNr: 9101, oldName: 'Zwilling', newBfsNr: 1631, date: '2011-01-01' }, { oldBfsNr: 9102, oldName: 'Zwilling', newBfsNr: 1631, date: '2011-01-01' });
  s.bfsRenumberings = [];
  const forward = rowsOf(s);
  const rev = { ...s, ortschaften: [...s.ortschaften].reverse(), bfsMutations: [...s.bfsMutations].reverse(), bfsMunicipalities: [...s.bfsMunicipalities].reverse() };
  const backward = buildSharedRows(rev);
  const pick = (rows) => rows.map((r) => [r.okey, r.latitude, r.longitude, JSON.stringify(r.properties)]).sort((a, b) => a[0].localeCompare(b[0]));
  assert.deepEqual(pick(backward), pick(forward));
  assert.ok(forward.some((r) => r.okey === 'chl-433-montagne-de-courtelary'), 'lowest bfsNr wins a tie');
  assert.ok(forward.some((r) => r.okey === 'chl-433-lucelle'));
  assert.equal(forward.filter((r) => r.okey === 'chl-1631-zwilling').length, 1);
  assert.equal(prop(forward.find((r) => r.okey === 'chl-1631-zwilling'), 'bfsNr'), '9101');
});

// ---- final review I6: duplicate localities fold before the okeys are minted ------------------------------------------
import { foldLocalityVariants, foldedLocalities } from './build.logic.mjs';

test('I6: «Bleiken b. Oberdiessbach» and «Bleiken bei Oberdiessbach» fold into one locality, the other spelling an alias', () => {
  const s = sources();
  s.bfsMunicipalities.push(muni(619, 'Oberdiessbach', 'BE', 246, 'Verwaltungskreis Bern-Mittelland'));
  s.ortschaften.push(ort('Bleiken b. Oberdiessbach', '3674', 619, 0.6, 46.84, 7.61), ort('Bleiken bei Oberdiessbach', '3674', 619, 0.3, 46.85, 7.62));
  const rows = rowsOf(s).filter((r) => r.parentKey === 'ch-619');
  assert.deepEqual(rows.map((r) => r.okey), ['chl-619-bleiken-b-oberdiessbach']);
  assert.deepEqual(rows[0].aliases, ['Bleiken bei Oberdiessbach']);
  assert.match(rows[0].index, /a:.*Bleiken bei Oberdiessbach/);
  assert.deepEqual(foldedLocalities(s), [{ kept: 'chl-619-bleiken-b-oberdiessbach', folded: 'chl-619-bleiken-bei-oberdiessbach' }]);
});

test('I6: a former municipality «Aeschlen» absorbs the Ortschaft «Aeschlen b. Oberdiessbach» and takes its point and PLZ', () => {
  const s = sources();
  s.bfsMunicipalities.push(muni(619, 'Oberdiessbach', 'BE', 246, 'Verwaltungskreis Bern-Mittelland'));
  s.bfsMutations.push({ oldBfsNr: 601, oldName: 'Aeschlen', newBfsNr: 619, date: '2010-01-01' });
  s.ortschaften.push(ort('Aeschlen b. Oberdiessbach', '3672', 619, 1, 46.83, 7.63));
  const rows = rowsOf(s).filter((r) => r.parentKey === 'ch-619');
  assert.deepEqual(rows.map((r) => r.okey), ['chl-619-aeschlen']);
  assert.deepEqual(rows[0].aliases, ['Aeschlen b. Oberdiessbach']);
  assert.equal(prop(rows[0], 'bfsNr'), '601');
  assert.equal(prop(rows[0], 'plz'), '3672');
  assert.equal(rows[0].latitude, 46.83);
});

test('I6: «X» is not folded when two «X bei …» sit under its municipality, nor across municipalities', () => {
  const r = (okey, parentKey, name) => ({ okey, parentKey, name, aliases: [], properties: [], latitude: 1, longitude: 1 });
  const { rows, folded } = foldLocalityVariants([
    r('chl-1-rohr', 'ch-1', 'Rohr'), r('chl-1-rohr-bei-a', 'ch-1', 'Rohr bei A'), r('chl-1-rohr-bei-b', 'ch-1', 'Rohr bei B'),
    r('chl-2-rohr-b-olten', 'ch-2', 'Rohr b. Olten'),
  ]);
  assert.equal(rows.length, 4);
  assert.deepEqual(folded, []);
});
