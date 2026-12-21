// pnpm exec esbuild scripts/import-icebergs.logic.test.ts --bundle --platform=node --packages=external \
//   --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/import-icebergs.logic.test.cjs
// node --test dist/scripts/import-icebergs.logic.test.cjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildIcebergs, icebergImagePath, icebergOkey, nmToKm, parseArchiveList, parseNicCsv, prdToStoreDate, usDateToStoreDate,
} from './import-icebergs.logic';

const NEW_CSV = '\uFEFFIceberg,Length (NM),Width (NM),Latitude,Longitude,Area (sqMI),Area (sqNM),Area (sqKM),Last Update\r\n'
  + 'A81,28,25,-52.65,-37.39,444.59,335.72,1151.47,12/18/2026\r\n'
  + 'D15A,51,22,-66.63,81.92,1172.77,885.59,3037.47,12/18/2026\r\n';
const OLD_CSV = 'Iceberg,Length (NM),Width (NM),Latitude,Longitude,Remarks,Last Update\r'
  + 'A23A,40,34,-73.78,-42.30,belle,10/14/2022\r'
  + 'D15A,51,24,-66.63,81.90,amere (grounded),10/14/2022\r'
  + ',,,,,,,,,,\r';

test('nautical miles become kilometres, rounded to 0.1', () => {
  assert.equal(nmToKm(28), 51.9);
  assert.equal(nmToKm(25), 46.3);
  assert.equal(nmToKm(0), 0);
});

test('dates: US «Last Update» and archive prd become StoreDate', () => {
  assert.equal(usDateToStoreDate('12/18/2026'), '20261218');
  assert.equal(usDateToStoreDate('1/5/2015'), '20150105');
  assert.equal(usDateToStoreDate('2026-12-18'), '');
  assert.equal(prdToStoreDate('13411072014'), '20141107');
  assert.equal(prdToStoreDate('13511072014'), '', 'only product 134 (CSV)');
});

test('names: footnote asterisks are stripped, anything but a NIC name is dropped', () => {
  const rows = parseNicCsv('Iceberg,Length (NM),Width (NM),Latitude,Longitude\n*C36,22,15,-67.9,147.5\nA61*,9,4,-66,-60\n'
    + '*B15K has broken up and is no longer large enough to track.,,,,\n../../x,1,1,-60,10\nA1/B,1,1,-60,10\nE12,1,1,-60,10', '20190208');
  assert.deepEqual(rows.map((r) => r.name), ['C36', 'A61']);
  assert.throws(() => icebergOkey('../x'));
});

test('okey and image path', () => {
  assert.equal(icebergOkey('A76C'), 'iceberg-a76c');
  assert.equal(icebergImagePath('bkg', 'A76C'), 'tenant/bkg/resource/iceberg-a76c/image/a76c.png');
});

test('archive list: unique prd ids in page order', () => {
  const html = '<a href="/File/DownloadArchive?prd=13412182026">x</a><a href="/File/DownloadArchive?prd=13412112026">y</a>'
    + '<a href="/File/DownloadArchive?prd=13412182026">x</a>';
  assert.deepEqual(parseArchiveList(html), ['13412182026', '13412112026']);
});

test('parses the current format (BOM, CRLF, area columns)', () => {
  const rows = parseNicCsv(NEW_CSV, '20261218');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { name: 'A81', lengthNm: 28, widthNm: 25, areaKm2: 1151.47, lat: -52.65, lng: -37.39, date: '20261218' });
});

test('parses the old format (Remarks, CR-only lines) and drops empty rows', () => {
  const rows = parseNicCsv(OLD_CSV, '20221014');
  assert.deepEqual(rows.map((r) => r.name), ['A23A', 'D15A']);
  assert.equal(rows[1].lng, 81.9);
  assert.equal(rows[1].date, '20221014');
});

test('a row without Last Update takes the file date; a bad position is dropped', () => {
  const rows = parseNicCsv('Iceberg,Length (NM),Width (NM),Latitude,Longitude\nB22A,29,25,-69.36,161.99\nX1,1,1,abc,10\nX2,1,1,45,10', '20150102');
  assert.deepEqual(rows.map((r) => [r.name, r.date]), [['B22A', '20150102']]);
});

test('an HTML error page parses to no rows', () => {
  assert.deepEqual(parseNicCsv('<!DOCTYPE html>\n<html lang="en">', '20180605'), []);
});

test('only icebergs of the newest snapshot; track ascending, one point per day', () => {
  const icebergs = buildIcebergs([
    { fileDate: '20261218', rows: parseNicCsv(NEW_CSV, '20261218') },
    { fileDate: '20221014', rows: parseNicCsv(OLD_CSV, '20221014') },
    { fileDate: '20221014', rows: parseNicCsv(OLD_CSV, '20221014') },
  ], 'bkg');
  assert.deepEqual(icebergs.map((i) => i.name), ['A81', 'D15A'], 'A23A is not in the newest file');
  const d15a = icebergs[1];
  assert.equal(d15a.okey, 'iceberg-d15a');
  assert.equal(d15a.lengthKm, 94.5, 'size from the newest file: 51 NM');
  assert.equal(d15a.widthKm, 40.7, '22 NM, not the older 24');
  assert.equal(icebergs[0].areaKm2, 1151.5, 'the measured USNIC area, rounded to 0.1 km²');
  assert.deepEqual(d15a.positions, [
    { at: '20221014', lat: -66.63, lng: 81.9 },
    { at: '20261218', lat: -66.63, lng: 81.92 },
  ]);
  assert.equal(d15a.imagePath, 'tenant/bkg/resource/iceberg-d15a/image/d15a.png');
});

test('no snapshots, no icebergs', () => {
  assert.deepEqual(buildIcebergs([], 'bkg'), []);
});
