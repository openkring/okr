// Downloads the public source files of the shared-places import (spec 2026-12-14-system-city-locations §5).
// Read-only GETs; every file lands in ~/okr-runs/shared-places/cache/<YYYY-MM-DD>/ and is re-used when present.
// Each downloadX() returns the absolute path of the plain-text file the matching parse*() in parse.logic.mjs reads.
// Not covered here: swissBOUNDARIES3D and the swisstopo height service (a later task decides the points).
import { createWriteStream, existsSync, mkdirSync, statSync, writeFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';
import JSZip from 'jszip';

/** BFS Amtliches Gemeindeverzeichnis: all levels (1 canton, 2 district, 3 municipality) valid on `date` (dd-mm-yyyy). */
export const bfsSnapshotUrl = (date) => `https://www.agvchapp.bfs.admin.ch/api/communes/snapshot?date=${date}`;
/** BFS mutations: one row per municipality involved in a merger/rename/district change since 1960-01-01. */
export const bfsMutationsUrl = (endDate) =>
  `https://www.agvchapp.bfs.admin.ch/api/communes/mutations?includeTerritoryExchange=False&startPeriod=01-01-1960&endPeriod=${endDate}`;
/** swisstopo «PLZ und Ortschaften» (Amtliches Ortschaftenverzeichnis), WGS84 CSV; E = longitude, N = latitude. */
export const ORTSCHAFTEN_URL =
  'https://data.geo.admin.ch/ch.swisstopo-vd.ortschaftenverzeichnis_plz/ortschaftenverzeichnis_plz/ortschaftenverzeichnis_plz_4326.csv.zip';
export const GEONAMES_BASE = 'https://download.geonames.org/export/dump';
export const CITIES5000_URL = `${GEONAMES_BASE}/cities5000.zip`;
export const ALTERNATE_NAMES_URL = `${GEONAMES_BASE}/alternateNamesV2.zip`;
export const ADMIN1_URL = `${GEONAMES_BASE}/admin1CodesASCII.txt`;
export const COUNTRY_INFO_URL = `${GEONAMES_BASE}/countryInfo.txt`;
/** Destatis GV100AD (fixed width, UTF-8) in a zip. «<n>QAktuell» is the rolling latest of quarter n; the newest file wins. */
export const destatisUrl = (q) =>
  `https://www.destatis.de/DE/Themen/Laender-Regionen/Regionales/Gemeindeverzeichnis/Administrativ/Archiv/GV100ADQ/GV100AD${q}QAktuell.zip?__blob=publicationFile`;
/** Statistik Austria (UTF-8, ';'): municipalities by Gemeindekennziffer, and the political districts. */
export const AT_MUNICIPALITIES_URL = 'https://www.statistik.at/verzeichnis/reglisten/gemliste_knz.csv';
export const AT_DISTRICTS_URL = 'https://www.statistik.at/verzeichnis/reglisten/polbezirke.csv';

const pad = (n) => String(n).padStart(2, '0');
/** YYYY-MM-DD in local time. */
export const isoDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** dd-mm-yyyy, the BFS API's date format. */
export const bfsDate = (d = new Date()) => `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;

export const cacheDir = (date = isoDate()) => {
  const dir = join(homedir(), 'okr-runs', 'shared-places', 'cache', date);
  mkdirSync(dir, { recursive: true });
  return dir;
};

/**
 * Stream `readable` into `<file>.part` and rename it to `file` only when the stream ended cleanly and, if
 * `expectedBytes` is known, the byte count matches. On any error the .part is deleted, so a cached `file` is always whole.
 */
export async function commitPart(readable, file, expectedBytes = null) {
  const part = `${file}.part`;
  try {
    await pipeline(readable, createWriteStream(part));
    const bytes = statSync(part).size;
    if (expectedBytes !== null && bytes !== expectedBytes) throw new Error(`${file}: expected ${expectedBytes} bytes, got ${bytes}`);
    renameSync(part, file);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
}

/** Write `data` to `file` via a .part file, so an interrupted write never leaves a cacheable file. */
const writeAtomic = (file, data) => {
  const part = `${file}.part`;
  try {
    writeFileSync(part, data);
    renameSync(part, file);
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
};

/** What each fetch did, so the caller can print «URL status size». */
export const fetchLog = [];

/** GET `url` into `file` unless it is cached. Rejects an HTML answer (some sites serve a 404 page with status 200). */
export async function fetchToFile(url, file, { allowHtml = false } = {}) {
  if (existsSync(file) && statSync(file).size > 0) {
    fetchLog.push({ url, status: 'cached', bytes: statSync(file).size, file });
    return file;
  }
  const res = await fetch(url, { headers: { 'user-agent': 'okr-shared-places-import' } });
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || !res.body) throw new Error(`GET ${url} -> ${res.status}`);
  if (!allowHtml && type.includes('text/html')) throw new Error(`GET ${url} answered HTML (${type}), not data`);
  // content-length counts the encoded bytes; only compare when the body was not content-decoded
  const len = Number(res.headers.get('content-length'));
  const expected = res.headers.get('content-encoding') || !len ? null : len;
  await commitPart(Readable.fromWeb(res.body), file, expected);
  fetchLog.push({ url, status: res.status, bytes: statSync(file).size, file });
  return file;
}

const memberOf = async (zipFile, test) => {
  const zip = await JSZip.loadAsync(readFileSync(zipFile));
  const entry = Object.values(zip.files).find((f) => !f.dir && test(f.name));
  if (!entry) throw new Error(`${zipFile}: no matching file in the archive`);
  return entry;
};

/** Extract the one member matching `test` to `out` as text, unless cached. */
async function unzipText(zipFile, out, test) {
  if (existsSync(out) && statSync(out).size > 0) return out;
  writeAtomic(out, await (await memberOf(zipFile, test)).async('nodebuffer'));
  return out;
}

export async function downloadBfsSnapshot(dir, date = new Date()) {
  return fetchToFile(bfsSnapshotUrl(bfsDate(date)), join(dir, 'bfs-snapshot.csv'));
}
export async function downloadBfsMutations(dir, date = new Date()) {
  return fetchToFile(bfsMutationsUrl(bfsDate(date)), join(dir, 'bfs-mutations.csv'));
}
export async function downloadOrtschaften(dir) {
  const zip = await fetchToFile(ORTSCHAFTEN_URL, join(dir, 'ortschaftenverzeichnis_4326.csv.zip'));
  return unzipText(zip, join(dir, 'ortschaftenverzeichnis.csv'), (n) => n.endsWith('.csv'));
}
export async function downloadGeonamesCities(dir) {
  const zip = await fetchToFile(CITIES5000_URL, join(dir, 'cities5000.zip'));
  return unzipText(zip, join(dir, 'cities5000.txt'), (n) => n === 'cities5000.txt');
}
export const downloadGeonamesAdmin1 = (dir) => fetchToFile(ADMIN1_URL, join(dir, 'admin1CodesASCII.txt'));
export const downloadGeonamesCountryInfo = (dir) => fetchToFile(COUNTRY_INFO_URL, join(dir, 'countryInfo.txt'));

/**
 * alternateNamesV2.zip is ~200 MB zipped and ~1 GB unzipped, too big for one string. It is streamed and reduced to the
 * rows of `langs` (and, when given, of the geonameids in `onlyIds`) into alternateNamesV2.filtered.txt.
 */
export async function downloadGeonamesAlternateNames(dir, { langs = ['de', 'en', 'fr', 'it', 'es'], onlyIds } = {}) {
  const out = join(dir, 'alternateNamesV2.filtered.txt');
  if (existsSync(out) && statSync(out).size > 0) return out;
  const zipFile = await fetchToFile(ALTERNATE_NAMES_URL, join(dir, 'alternateNamesV2.zip'));
  const entry = await memberOf(zipFile, (n) => n === 'alternateNamesV2.txt');
  const want = new Set(langs);
  const part = `${out}.part`;
  const sink = createWriteStream(part);
  try {
    const lines = createInterface({ input: entry.nodeStream('nodebuffer'), crlfDelay: Infinity });
    for await (const line of lines) {
      const c = line.split('\t');
      if (!want.has(c[2])) continue;
      if (onlyIds && !onlyIds.has(c[1])) continue;
      sink.write(line + '\n');
    }
    await new Promise((resolve, reject) => sink.end((e) => (e ? reject(e) : resolve())));
    renameSync(part, out);
  } catch (e) {
    sink.destroy();
    rmSync(part, { force: true });
    throw e;
  }
  return out;
}

/** The newest GV100AD_<ddmmyyyy>.txt of the four rolling «QAktuell» archives, written to GV100AD.txt. */
export async function downloadDestatis(dir) {
  const out = join(dir, 'GV100AD.txt');
  if (existsSync(out) && statSync(out).size > 0) return out;
  let best = null;
  for (const q of [1, 2, 3, 4]) {
    let zipFile;
    try {
      zipFile = await fetchToFile(destatisUrl(q), join(dir, `GV100AD_${q}QAktuell.zip`));
    } catch {
      continue; // that quarter is not published (yet)
    }
    const entry = await memberOf(zipFile, (n) => /^GV100AD_\d{8}\.txt$/.test(n));
    const [, d, m, y] = /(\d{2})(\d{2})(\d{4})/.exec(entry.name);
    const stamp = `${y}${m}${d}`;
    if (!best || stamp > best.stamp) best = { stamp, zipFile, name: entry.name };
  }
  if (!best) throw new Error('Destatis: no GV100AD archive answered');
  return unzipText(best.zipFile, out, (n) => n === best.name);
}

export const downloadStatistikAustriaMunicipalities = (dir) => fetchToFile(AT_MUNICIPALITIES_URL, join(dir, 'at-gemliste_knz.csv'));
export const downloadStatistikAustriaDistricts = (dir) => fetchToFile(AT_DISTRICTS_URL, join(dir, 'at-polbezirke.csv'));

/** Every source, cities first so the alternate names can be cut to their ids. Returns the file paths by name. */
export async function downloadAll(dir = cacheDir(), date = new Date()) {
  const files = {};
  files.bfsSnapshot = await downloadBfsSnapshot(dir, date);
  files.bfsMutations = await downloadBfsMutations(dir, date);
  files.ortschaften = await downloadOrtschaften(dir);
  files.cities = await downloadGeonamesCities(dir);
  files.admin1 = await downloadGeonamesAdmin1(dir);
  files.countryInfo = await downloadGeonamesCountryInfo(dir);
  const ids = new Set(readFileSync(files.cities, 'utf8').split('\n').map((l) => l.split('\t')[0]).filter(Boolean));
  files.alternateNames = await downloadGeonamesAlternateNames(dir, { onlyIds: ids });
  files.destatis = await downloadDestatis(dir);
  files.atMunicipalities = await downloadStatistikAustriaMunicipalities(dir);
  files.atDistricts = await downloadStatistikAustriaDistricts(dir);
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = cacheDir();
  const files = await downloadAll(dir);
  for (const f of fetchLog) console.log(`${f.status}\t${f.bytes}\t${f.url}`);
  for (const [k, v] of Object.entries(files)) console.log(`${k}\t${statSync(v).size}\t${v}`);
}
