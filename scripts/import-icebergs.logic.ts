/**
 * Pure helpers of `import-icebergs.ts`: parse the weekly U.S. National Ice Center (USNIC) Antarctic iceberg
 * CSVs, convert sizes and build one resource per current iceberg with its weekly track.
 *
 * Test: see import-icebergs.logic.test.ts.
 */
import type { ResourcePosition } from '@okr/shared-models';

/** One row of a USNIC iceberg CSV. `date` is the row's «Last Update» as StoreDate (yyyyMMdd). */
export interface NicRow {
  name: string;
  lengthNm: number;
  widthNm: number;
  /** «Area (sqKM)», measured by USNIC (not length × width); 0 in older files without areas. */
  areaKm2: number;
  lat: number;
  lng: number;
  date: string;
}

/** One weekly archive file: its date (StoreDate) and its rows. */
export interface NicSnapshot {
  fileDate: string;
  rows: NicRow[];
}

/** The fields of a resource that the import writes (the rest keep the ResourceModel defaults). */
export interface IcebergResource {
  okey: string;
  name: string;
  lengthKm: number;
  widthKm: number;
  areaKm2: number;
  imagePath: string;
  positions: ResourcePosition[];
}

export const NM_TO_KM = 1.852;
export const ICEBERG_TYPE = 'iceberg';
/** Key of the USNIC area in `ResourceModel.data` (km², a number): ResourceModel has no area field. */
export const ICEBERG_AREA_KEY = 'areaKm2';

/** Nautical miles to kilometres, rounded to 0.1 km (the source gives whole nautical miles). */
export function nmToKm(nm: number): number {
  return Math.round(nm * NM_TO_KM * 10) / 10;
}

/** A NIC iceberg name: sector letter A–D, a number, up to two suffix letters (`A76C`, `B09B`, `B15AB`). */
export const NIC_NAME = /^[A-D]\d{1,3}[A-Z]{0,2}$/;

/**
 * NIC name as the archive writes it, upper case without spaces or footnote asterisks (`*C36`, `B30**`); `B09B`
 * keeps its zero, as the archive has written it since 2014. '' when the result is not a NIC name: the name goes
 * into a document id, a Storage path and a URL, so anything else in the first column (a footnote sentence,
 * a path) is dropped.
 */
export function normalizeName(raw: string): string {
  const name = raw.replace(/\s+/g, '').replace(/^\*+|\*+$/g, '').toUpperCase();
  return NIC_NAME.test(name) ? name : '';
}

/** The resource okey of an iceberg: `iceberg-<lower-case NIC name>`. */
export function icebergOkey(name: string): string {
  const nic = normalizeName(name);
  if (!nic) throw new Error(`not a NIC iceberg name: ${JSON.stringify(name)}`);
  return `iceberg-${nic.toLowerCase()}`;
}

/** Storage path of the iceberg's picture (a `tenant/…` path, so checkUrlType reads it as `storage`). */
export function icebergImagePath(tenantId: string, name: string): string {
  return `tenant/${tenantId}/resource/${icebergOkey(name)}/image/${normalizeName(name).toLowerCase()}.png`;
}

/** `12/18/2026` or `1/5/2015` → `20261218` / `20150105`; '' when it does not parse. */
export function usDateToStoreDate(value: string): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim());
  if (!m) return '';
  return `${m[3]}${m[1].padStart(2, '0')}${m[2].padStart(2, '0')}`;
}

/** `prd=13412182026` (product 134, then MMDDYYYY) → `20261218`; '' when it does not parse. */
export function prdToStoreDate(prd: string): string {
  const m = /^134(\d{2})(\d{2})(\d{4})$/.exec(prd);
  return m ? `${m[3]}${m[1]}${m[2]}` : '';
}

/** All archive file ids (`prd`) in the HTML that the archive search returns, newest first as listed. */
export function parseArchiveList(html: string): string[] {
  return [...new Set([...html.matchAll(/DownloadArchive\?prd=(\d+)/g)].map((m) => m[1]))];
}

/** Splits one CSV line; handles double-quoted fields (defensive: no archive file quotes today). */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/**
 * Parses one USNIC CSV by its header names (the column set changed over the years: older files have «Remarks»
 * and no areas). Rows without a name or a valid position are dropped; a row without «Last Update» gets `fileDate`.
 */
export function parseNicCsv(text: string, fileDate: string): NicRow[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const col = (prefix: string) => header.findIndex((h) => h.startsWith(prefix));
  const iName = col('iceberg'), iLen = col('length'), iWid = col('width'), iLat = col('latitude'), iLng = col('longitude'), iUpd = col('last update');
  const iArea = col('area (sqkm)');
  if (iName < 0 || iLat < 0 || iLng < 0) return [];
  const rows: NicRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const name = normalizeName(cells[iName] ?? '');
    const lat = Number(cells[iLat]);
    const lng = Number(cells[iLng]);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 0 || lng < -180 || lng > 180) continue;
    rows.push({
      name,
      lengthNm: iLen >= 0 ? Number(cells[iLen]) || 0 : 0,
      widthNm: iWid >= 0 ? Number(cells[iWid]) || 0 : 0,
      areaKm2: iArea >= 0 ? Number(cells[iArea]) || 0 : 0,
      lat,
      lng,
      date: (iUpd >= 0 ? usDateToStoreDate(cells[iUpd] ?? '') : '') || fileDate,
    });
  }
  return rows;
}

/**
 * One resource per iceberg of the newest snapshot: size from that snapshot (km), track from every snapshot
 * that lists it (ascending, one point per day, the newer snapshot wins on a duplicate day).
 */
export function buildIcebergs(snapshots: NicSnapshot[], tenantId: string): IcebergResource[] {
  const sorted = [...snapshots].filter((s) => s.fileDate).sort((a, b) => a.fileDate.localeCompare(b.fileDate));
  const latest = sorted[sorted.length - 1];
  if (!latest) return [];
  const current = new Map(latest.rows.map((r) => [r.name, r]));
  const tracks = new Map<string, Map<string, ResourcePosition>>();
  for (const snap of sorted) {
    for (const row of snap.rows) {
      if (!current.has(row.name)) continue;
      const track = tracks.get(row.name) ?? new Map<string, ResourcePosition>();
      track.set(row.date, { at: row.date, lat: row.lat, lng: row.lng });
      tracks.set(row.name, track);
    }
  }
  return [...current.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((row) => ({
      okey: icebergOkey(row.name),
      name: row.name,
      lengthKm: nmToKm(row.lengthNm),
      widthKm: nmToKm(row.widthNm),
      areaKm2: Math.round(row.areaKm2 * 10) / 10,
      imagePath: icebergImagePath(tenantId, row.name),
      positions: [...(tracks.get(row.name)?.values() ?? [])].sort((a, b) => a.at.localeCompare(b.at)),
    }));
}
