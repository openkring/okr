import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mkdtempSync, readFileSync as rf, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { commitPart } from './sources.mjs';
import {
  parseAdmin1,
  parseAlternateNames,
  parseBfsMunicipalities,
  parseBfsMutations,
  parseCountryInfo,
  parseDestatis,
  parseGeonamesCities,
  parseOrtschaften,
  parseStatistikAustria,
} from './parse.logic.mjs';

const fx = (name) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name), 'utf8');

test('parseBfsMunicipalities: Küsnacht (ZH) -> 154, ZH, district 107', () => {
  const rows = parseBfsMunicipalities(fx('bfs-snapshot.csv'));
  assert.equal(rows.length, 4, 'only level-3 rows');
  assert.deepEqual(rows.find((r) => r.bfsNr === 154), {
    bfsNr: 154, name: 'Küsnacht', officialName: 'Küsnacht (ZH)', canton: 'ZH', districtNr: 107, districtName: 'Bezirk Meilen',
  });
});
test('parseBfsMunicipalities: a HistoricalCode shared by a district and another level does not mix up the parents', () => {
  const csv = [
    'HistoricalCode,BfsCode,ValidFrom,ValidTo,Level,Parent,Name,ShortName,Inscription,Radiation,Rec_Type_fr,Rec_Type_de',
    '1,1,12.09.1848,,1,,Zürich,ZH,,,,',
    '10078,103,12.09.1848,,2,1,Bezirk Horgen,Horgen,100,,,',
    '10013,6158,12.09.1848,,2,1,Bezirk Monthey,Monthey,100,,,',
    '10078,6158,12.09.1848,,3,10013,Vionnaz,Vionnaz,,,,',
    '11745,131,01.01.1893,,3,10078,Adliswil,Adliswil,3917,,,',
  ].join('\n');
  const r = parseBfsMunicipalities(csv).find((x) => x.bfsNr === 131);
  assert.equal(r.districtName, 'Bezirk Horgen');
  assert.equal(r.canton, 'ZH');
});
test('parseBfsMunicipalities: canton without districts carries its pseudo district', () => {
  const r = parseBfsMunicipalities(fx('bfs-snapshot.csv')).find((x) => x.bfsNr === 1631);
  assert.equal(r.canton, 'GL');
  assert.equal(r.districtNr, 800);
  assert.equal(r.districtName, 'Kanton Glarus');
  assert.equal(r.name, 'Glarus Süd');
});
test('parseBfsMutations: keeps absorptions, drops renames, district changes and the surviving municipality', () => {
  const rows = parseBfsMutations(fx('bfs-mutations.csv'));
  assert.equal(rows.length, 13);
  assert.deepEqual(rows.find((r) => r.oldBfsNr === 1605), { oldBfsNr: 1605, oldName: 'Elm', newBfsNr: 1631, date: '2011-01-01' });
  assert.deepEqual(rows.find((r) => r.oldBfsNr === 3335), { oldBfsNr: 3335, oldName: 'Jona', newBfsNr: 3340, date: '2007-01-01' });
  assert.ok(rows.find((r) => r.oldBfsNr === 2451), 'Ichertswil is absorbed');
  assert.deepEqual(rows.find((r) => r.oldBfsNr === 2455), { oldBfsNr: 2455, oldName: 'Lüterkofen', newBfsNr: 2455, date: '1961-01-01' }, '29 -> 21 with the surviving number');
  assert.deepEqual(rows.find((r) => r.oldBfsNr === 4831), { oldBfsNr: 4831, oldName: 'Langenhart', newBfsNr: 4831, date: '1967-06-01' }, '29 -> 26');
  assert.equal(rows.find((r) => r.oldBfsNr === 5886)?.oldName, 'Montreux-Châtelard');
  assert.deepEqual(rows.find((r) => r.oldBfsNr === 6507), { oldBfsNr: 6507, oldName: 'Môtiers (NE)', newBfsNr: 6512, date: '2009-01-01' });
  assert.deepEqual(rows.find((r) => r.oldBfsNr === 3404), { oldBfsNr: 3404, oldName: 'Henau', newBfsNr: 3408, date: '1964-03-10' }, 'listed exception');
  assert.equal(rows.find((r) => r.oldBfsNr === 4752), undefined, 'Wilen bei Wil is a rename (step 23)');
  assert.equal(rows.find((r) => r.oldBfsNr === 3972), undefined, 'a spelling change is no absorption');
  assert.equal(rows.find((r) => r.oldBfsNr === 5512), undefined, 'a district change is no absorption');
});
test('parseBfsMutations: ignores absorptions before 1960-01-01', () => {
  const csv = fx('bfs-mutations.csv').split('\n')[0] + '\n1,01.01.1959,1,1,Alt,1,X,29,2,2,Neu,1,X,21\n';
  assert.deepEqual(parseBfsMutations(csv), []);
});

test('parseOrtschaften: strips the BOM, reads share as a fraction and E/N as lng/lat', () => {
  const rows = parseOrtschaften(fx('ortschaften.csv'));
  assert.equal(rows.length, 8);
  const u = rows.find((r) => r.name === 'Uerikon');
  assert.deepEqual({ ...u, lat: undefined, lng: undefined }, { name: 'Uerikon', plz: '8713', bfsNr: 158, lat: undefined, lng: undefined, areaShare: 1 });
  assert.ok(Math.abs(u.lat - 47.2374197) < 1e-6 && Math.abs(u.lng - 8.7551979) < 1e-6);
});
test('parseOrtschaften: an Ortschaft over several municipalities keeps one row each with its share', () => {
  const forch = parseOrtschaften(fx('ortschaften.csv')).filter((r) => r.name === 'Forch');
  assert.deepEqual(forch.map((r) => [r.bfsNr, r.areaShare]), [[195, 0.69615], [154, 0.28996], [192, 0.0139]]);
});

test('parseGeonamesCities: PPL, PPLA*, PPLC kept; PPLX dropped', () => {
  const rows = parseGeonamesCities(fx('cities.tsv'));
  assert.deepEqual(rows.map((r) => r.geonameid), [2657896, 2661552, 2867714, 2803515, 3039163]);
  assert.equal(rows.find((r) => r.featureCode === 'PPLX'), undefined);
  const { alternates, ...munich } = rows.find((r) => r.geonameid === 2867714);
  assert.ok(alternates.includes('München'));
  assert.deepEqual(munich, {
    geonameid: 2867714, name: 'Munich', asciiName: 'Munich', countryCode: 'DE', admin1: '02', featureCode: 'PPLA',
    population: 1505005, lat: 48.13743, lng: 11.57549, elevation: 524,
  });
});
test('parseGeonamesCities: elevation is null when neither elevation nor dem is given', () => {
  const row = ['1', 'A', 'A', '', '1.5', 2.5, 'P', 'PPL', 'CH', '', 'ZH', '', '', '', '100', '', '', 'Europe/Zurich', ''].join('\t');
  assert.equal(parseGeonamesCities(row)[0].elevation, null);
});

const alt = (id, geo, lang, name, pref = '', short = '', coll = '', hist = '') => [id, geo, lang, name, pref, short, coll, hist, '', ''].join('\t');
test('parseAlternateNames: Munich for München, the preferred name per language', () => {
  const names = parseAlternateNames(fx('alternate-names.tsv'));
  const m = names.get(2867714);
  assert.equal(m.get('en'), 'Munich');
  assert.equal(m.get('de'), 'München', 'isPreferredName beats the earlier Muenchen row');
  assert.equal(m.get('fr'), 'Munich');
  assert.equal(m.get('it'), 'Monaco di Baviera');
  assert.equal(m.get('es'), 'Múnich');
  assert.equal(names.get(2657896).get('en'), 'Zurich');
});
test('parseAlternateNames: without a preferred row the first plain row wins (not short, colloquial, historic)', () => {
  const tsv = [
    alt(1, 7, 'de', 'Kurz', '', '1'),
    alt(2, 7, 'de', 'Umgangssprache', '', '', '1'),
    alt(3, 7, 'de', 'Früher', '', '', '', '1'),
    alt(4, 7, 'de', 'Erster', ''),
    alt(5, 7, 'de', 'Zweiter', ''),
  ].join('\n');
  assert.equal(parseAlternateNames(tsv).get(7).get('de'), 'Erster');
});
test('parseAlternateNames: a preferred row wins even when it comes last, languages outside the list are dropped', () => {
  const tsv = [alt(1, 7, 'de', 'Erster'), alt(2, 7, 'de', 'Bevorzugt', '1'), alt(3, 7, 'ru', 'Рус', '1'), alt(4, 8, 'link', 'http://x', '1')].join('\n');
  const names = parseAlternateNames(tsv);
  assert.equal(names.get(7).get('de'), 'Bevorzugt');
  assert.equal(names.get(7).has('ru'), false);
  assert.equal(names.has(8), false);
  assert.equal(parseAlternateNames(tsv, ['ru']).get(7).get('ru'), 'Рус');
});

test('parseAdmin1: keyed by country.code', () => {
  const m = parseAdmin1(fx('admin1.tsv'));
  assert.deepEqual(m.get('CH.ZH'), { key: 'CH.ZH', countryCode: 'CH', code: 'ZH', name: 'Zurich', asciiName: 'Zurich', geonameid: 2657895 });
  assert.equal(m.get('DE.02').name, 'Bavaria');
});
test('parseCountryInfo: keyed by ISO code, comments skipped', () => {
  const m = parseCountryInfo(fx('country-info.tsv'));
  assert.equal(m.size, 5);
  assert.deepEqual(m.get('CH'), { iso: 'CH', iso3: 'CHE', name: 'Switzerland', capital: 'Bern', continent: 'EU', population: 9092436, geonameid: 2658434 });
});

test('parseDestatis: AGS, Kreis, names; unpopulated unincorporated areas dropped', () => {
  const rows = parseDestatis(fx('destatis-gv100ad.txt'));
  assert.deepEqual(rows.map((r) => r.ags), ['09162000', '09188139', '14625020', '12060024', '12060034']);
  assert.deepEqual(rows[0], { ags: '09162000', name: 'München', officialName: 'München, Landeshauptstadt', kreis: '09162', kreisName: 'München', land: '09', landName: 'Bayern' });
  assert.equal(rows[1].kreisName, 'Landkreis Starnberg');
  assert.equal(rows[1].name, 'Starnberg');
  assert.equal(rows[2].name, 'Bautzen / Budyšin');
  assert.equal(rows[2].landName, 'Sachsen');
  assert.deepEqual([rows[3].name, rows[3].officialName, rows[3].kreis], ['Biesenthal', 'Biesenthal, Stadt', '12060'], 'the 3 digits after the Kreis are the Gemeinde, the Verband follows');
});

test('parseStatistikAustria: GKZ, Bezirk (first 3), Wien once', () => {
  const rows = parseStatistikAustria(fx('at-gemeinden.csv'), fx('at-bezirke.csv'));
  assert.deepEqual(rows.map((r) => r.gkz), ['10101', '70101', '70354', '90001']);
  assert.deepEqual(rows[1], { gkz: '70101', name: 'Innsbruck', bezirk: '701', bezirkName: 'Innsbruck-Stadt', land: '07', landName: 'Tirol' });
  assert.equal(rows[2].bezirkName, 'Innsbruck-Land');
  assert.deepEqual([rows[3].bezirk, rows[3].bezirkName], ['900', 'Wien(Stadt)']);
});

test('commitPart: renames the .part file only when the byte count matches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp-'));
  const file = join(dir, 'a.txt');
  await commitPart(Readable.from([Buffer.from('hello')]), file, 5);
  assert.equal(rf(file, 'utf8'), 'hello');
  assert.equal(existsSync(file + '.part'), false);
});
test('commitPart: a short download throws, leaves no cache file and no .part', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp-'));
  const file = join(dir, 'b.txt');
  await assert.rejects(commitPart(Readable.from([Buffer.from('hel')]), file, 5), /expected 5 bytes/);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(file + '.part'), false);
});
test('commitPart: a failing stream deletes the .part file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sp-'));
  const file = join(dir, 'c.txt');
  const bad = new Readable({ read() { this.push('x'); this.destroy(new Error('boom')); } });
  await assert.rejects(commitPart(bad, file, null), /boom/);
  assert.equal(existsSync(file), false);
  assert.equal(existsSync(file + '.part'), false);
});
