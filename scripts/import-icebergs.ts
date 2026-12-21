/**
 * IMPORT (repeatable) — the named Antarctic icebergs of the U.S. National Ice Center (USNIC) as resources of
 * type `iceberg`, with their size, picture and weekly track since 2014-11-07 (data model 2026-12-21).
 *
 * SOURCES (open data, U.S. government):
 *   - archive search  https://usicecenter.gov/Products/ArchiveSearchMulti?table=IcebergProducts — one CSV per
 *     week (product 134, «Antarctic Icebergs CSV»), each listing every tracked iceberg of that week: name, length
 *     and width in nautical miles, position, last update;
 *   - picture         https://usicecenter.gov/images/icebergs/<NAME>.png (the image on the USNIC iceberg table).
 *   The Norwegian Polar Institute's SCAR iceberg database (doi 10.21334/npolar.2021.e4b9a604) was checked and is
 *   NOT used: it holds ship sightings 1977–2010 by size class, without iceberg names.
 *
 * WHAT IT WRITES, for each iceberg in the NEWEST weekly file (the «current» icebergs, ~30):
 *   1. Storage `tenant/<tenant>/resource/iceberg-<name>/image/<name>.png` — the USNIC picture (overwritten; some
 *      icebergs have none: then no upload, and `imageUrl` stays '' on a new doc and unchanged on an existing one);
 *   2. `resources/iceberg-<name>`: new → a full ResourceModel (type `iceberg`, tenants [<tenant>]);
 *      existing → only `length`, `width` (km), `imageUrl`, `positions`, `index`; other fields (description, tags)
 *      that someone edited are kept.
 *   `positions` = one point per «Last Update» day from every weekly file that lists the iceberg, ascending.
 *   Icebergs that left the list (melted, below the size threshold) are not touched; they are only reported.
 *
 * NOT DONE: the `resource_type` category gets no `iceberg` item (it is a shared list; add it by hand where
 * the type should be selectable).
 *
 * The weekly CSVs are cached in --cache (default: <os tmp>/usnic-icebergs), so a second run fetches only new weeks.
 *
 * Usage (bundled first: the repo runs .ts scripts as ESM, where extension-less imports fail):
 *   pnpm exec esbuild scripts/import-icebergs.ts --bundle --platform=node --packages=external \
 *     --tsconfig=tsconfig.base.json --format=cjs --outfile=dist/scripts/import-icebergs.cjs
 *   node dist/scripts/import-icebergs.cjs                       # dry run, tenant bkg
 *   node dist/scripts/import-icebergs.cjs --apply               # write
 *   node dist/scripts/import-icebergs.cjs --tenant=<id> --cache=<dir> [--apply]
 *
 * Requires: gcloud auth application-default login (or GOOGLE_APPLICATION_CREDENTIALS).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import { ResourceCollection, ResourceModel } from '@okr/shared-models';
import {
  buildIcebergs, ICEBERG_AREA_KEY, ICEBERG_TYPE, type IcebergResource, type NicSnapshot, parseArchiveList, parseNicCsv, prdToStoreDate,
} from './import-icebergs.logic';

const USNIC = 'https://usicecenter.gov';
const FIRST_ARCHIVE_DAY = '11/01/2014';
const PAUSE_MS = 250; // between downloads: a public government server, no hurry

const apply = process.argv.includes('--apply');
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const tenantId = arg('tenant') ?? 'bkg';
const cacheDir = arg('cache') ?? join(tmpdir(), 'usnic-icebergs');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${url}`);
  return res;
}

function usToday(): string {
  const d = new Date();
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
}

/** The prd ids of all weekly CSVs in the archive. */
async function listArchive(): Promise<string[]> {
  const body = new URLSearchParams({
    searchText: 'IcebergProducts', searchProduct: 'Antarctic Icebergs CSV', startDate: FIRST_ARCHIVE_DAY, endDate: usToday(),
  });
  const res = await fetchOk(`${USNIC}/Products/DisplaySearchResults`, { method: 'POST', body });
  return parseArchiveList(await res.text());
}

/** All weekly snapshots, from the cache where present. A file that comes back as HTML is skipped, not cached. */
async function loadSnapshots(prds: string[]): Promise<NicSnapshot[]> {
  mkdirSync(cacheDir, { recursive: true });
  const snapshots: NicSnapshot[] = [];
  let fetched = 0, skipped = 0;
  for (const prd of prds) {
    const fileDate = prdToStoreDate(prd);
    if (!fileDate) { skipped++; continue; }
    const file = join(cacheDir, `${prd}.csv`);
    let text: string;
    if (existsSync(file)) {
      text = readFileSync(file, 'utf8');
    } else {
      const res = await fetch(`${USNIC}/File/DownloadArchive?prd=${prd}`, { signal: AbortSignal.timeout(60_000) });
      await sleep(PAUSE_MS);
      // a week the archive lists but no longer has (e.g. 2020-08-28) answers 404: skip it, the track just has a gap
      if (res.status === 404) { skipped++; console.warn(`  ${prd}: not in the archive (404), skipped`); continue; }
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}: archive file ${prd}`);
      text = await res.text();
      if (/^\s*<!DOCTYPE/i.test(text)) { skipped++; console.warn(`  ${prd}: HTML instead of CSV, skipped`); continue; }
      fetched++;
      writeFileSync(file, text);
    }
    const rows = parseNicCsv(text, fileDate);
    if (rows.length === 0) { skipped++; continue; }
    snapshots.push({ fileDate, rows });
  }
  console.log(`  weekly files: ${prds.length} listed · ${fetched} downloaded · ${prds.length - fetched - skipped} from cache · ${skipped} skipped`);
  return snapshots;
}

/** `data` with the USNIC area set (other entries kept); no entry when USNIC gives no area. */
function areaData(data: unknown, areaKm2: number): { key: string; value: unknown }[] {
  const others = (Array.isArray(data) ? data : []).filter((p) => p?.key !== ICEBERG_AREA_KEY);
  return areaKm2 > 0 ? [...others, { key: ICEBERG_AREA_KEY, value: areaKm2 }] : others;
}

/** A complete new resource document (no okey: that is the document id). */
function newIcebergDoc(berg: IcebergResource, index: string): Record<string, unknown> {
  const defaults: Record<string, unknown> = { ...new ResourceModel(tenantId) };
  delete defaults['okey'];
  return {
    ...defaults,
    name: berg.name,
    type: ICEBERG_TYPE,
    subType: '',
    usage: '',
    description: `Antarctic iceberg ${berg.name}, named and tracked by the U.S. National Ice Center (USNIC).`,
    length: berg.lengthKm,
    width: berg.widthKm,
    imageUrl: berg.imagePath,
    positions: berg.positions,
    data: areaData([], berg.areaKm2),
    index,
  };
}

async function main() {
  if (!getApps().length) initializeApp({ projectId: 'bkaiser-org', storageBucket: 'bkaiser-org.appspot.com' });
  const db = getFirestore();
  const bucket = getStorage().bucket();
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} — USNIC icebergs → resources of tenant ${tenantId} · cache ${cacheDir}\n`);

  const prds = await listArchive();
  if (prds.length === 0) throw new Error('the USNIC archive listed no iceberg CSV');
  const icebergs = buildIcebergs(await loadSnapshots(prds), tenantId);
  console.log(`  current icebergs: ${icebergs.length}\n`);

  for (const berg of icebergs) {
    const ref = db.collection(ResourceCollection).doc(berg.okey);
    const snap = await ref.get();
    const exists = snap.exists;
    if (exists && (snap.get('type') !== ICEBERG_TYPE || !(snap.get('tenants') ?? []).includes(tenantId))) {
      console.warn(`  skip   ${berg.okey}: the existing document is not an iceberg of tenant ${tenantId} (type ${snap.get('type')}, tenants ${JSON.stringify(snap.get('tenants'))})`);
      continue;
    }
    const index = `n:${berg.name} t:${ICEBERG_TYPE}`;
    const first = berg.positions[0]?.at ?? '-';
    console.log(`  ${exists ? 'update' : 'create'} ${berg.okey.padEnd(14)} ${String(berg.lengthKm).padStart(5)} × ${String(berg.widthKm).padEnd(5)} km · ${String(berg.areaKm2).padStart(6)} km² · ${String(berg.positions.length).padStart(3)} positions since ${first}`);
    if (!apply) continue;

    // USNIC has no picture for some icebergs (e.g. a new one): 404 → no upload, imageUrl stays as it is ('' when new)
    const imgRes = await fetch(`${USNIC}/images/icebergs/${encodeURIComponent(berg.name)}.png`, { signal: AbortSignal.timeout(60_000) });
    let hasImage = false;
    if (imgRes.ok) {
      await bucket.file(berg.imagePath).save(Buffer.from(await imgRes.arrayBuffer()), { contentType: 'image/png', resumable: false });
      hasImage = true;
    } else if (imgRes.status === 404) {
      console.warn(`         ${berg.okey}: no USNIC picture (404)`);
    } else {
      throw new Error(`${imgRes.status} ${imgRes.statusText}: picture of ${berg.name}`);
    }
    await sleep(PAUSE_MS);

    if (exists) {
      await ref.update({
        length: berg.lengthKm, width: berg.widthKm, positions: berg.positions, data: areaData(snap.get('data'), berg.areaKm2), index, ...(hasImage ? { imageUrl: berg.imagePath } : {}),
      });
    } else {
      await ref.set({ ...newIcebergDoc(berg, index), imageUrl: hasImage ? berg.imagePath : '' });
    }
  }

  const current = new Set(icebergs.map((b) => b.okey));
  const stored = await db.collection(ResourceCollection).where('type', '==', ICEBERG_TYPE).where('tenants', 'array-contains', tenantId).get();
  const gone = stored.docs.map((d) => d.id).filter((id) => !current.has(id));
  if (gone.length) console.log(`\n  no longer in the USNIC list (left unchanged): ${gone.join(', ')}`);
  console.log(apply ? '\nDone.' : '\nDry run — re-run with --apply to write.');
}

main().catch((err) => { console.error(err); process.exit(1); });
