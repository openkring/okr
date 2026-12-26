// Nightly job (spec 1.228): keeps the MaxMind GeoLite2 Country, ASN and City databases in the PRIVATE bucket
// fresh (never the default bucket: imgix serves it publicly, and the GeoLite2 EULA forbids
// redistribution). It acts only when a file is older than 30 days (MaxMind publishes twice a week; the
// licence asks for regular refreshes, not daily downloads).
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { Reader } from '@maxmind/geoip2-node';
import { gunzipSync } from 'zlib';
import { privateBucket } from '../_storage/private-bucket';
import { GEO_ASN_PATH, GEO_COUNTRY_PATH } from './geo';
import { GEO_CITY_PATH } from './geo-city';

export const maxmindAccountId = defineSecret('MAXMIND_ACCOUNT_ID');
export const maxmindLicenseKey = defineSecret('MAXMIND_LICENSE_KEY');

const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

const DATABASES = [
  { edition: 'GeoLite2-Country', path: GEO_COUNTRY_PATH },
  { edition: 'GeoLite2-ASN', path: GEO_ASN_PATH },
  { edition: 'GeoLite2-City', path: GEO_CITY_PATH },
];

/** What zlib takes by itself; a smaller archive gains nothing. */
const DEFAULT_CHUNK = 16 * 1024;
/** Well above the City archive, the largest one; a size beyond it is not believed. */
const MAX_CHUNK = 200 * 1024 * 1024;

/**
 * The buffer size that unpacks a gzip file in one piece; zlib's own small pieces are joined at the end, which takes the
 * unpacked size twice. The last four bytes name that size; one byte more, or zlib asks for a second piece.
 * Undefined (zlib's default) for a file too short to be gzip or an implausible size.
 */
export function unpackChunkSize(gz: Buffer): number | undefined {
  if (gz.length < 18) return undefined; // header and trailer alone
  const size = gz.readUInt32LE(gz.length - 4) + 1;
  return size > DEFAULT_CHUNK && size <= MAX_CHUNK ? size : undefined;
}

/**
 * The first `.mmdb` entry of a gzipped ustar archive (512-byte headers: name 0..100, size octal 124..136),
 * as a view of the unpacked archive: a copy of the City database would cost about 60 MB more.
 */
export function extractMmdb(gz: Buffer): Buffer | undefined {
  const tar = gunzipSync(gz, { chunkSize: unpackChunkSize(gz) });
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header[0] === 0) return undefined; // end-of-archive block
    const name = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const size = parseInt(header.toString('ascii', 124, 136).replace(/\0.*$/s, '').trim(), 8) || 0;
    const start = offset + 512;
    const typeflag = header[156]; // only regular files: a pax header entry may carry the same name
    if ((typeflag === 0x30 || typeflag === 0) && name.endsWith('.mmdb')) return tar.subarray(start, start + size);
    offset = start + Math.ceil(size / 512) * 512;
  }
  return undefined;
}

async function isFresh(path: string): Promise<boolean> {
  try {
    const [meta] = await privateBucket().file(path).getMetadata();
    const updated = Date.parse(String(meta.updated ?? ''));
    return !Number.isNaN(updated) && Date.now() - updated < MAX_AGE_MS;
  } catch {
    return false; // missing file: fetch it
  }
}

async function refreshOne(edition: string, path: string): Promise<void> {
  const auth = Buffer.from(`${maxmindAccountId.value()}:${maxmindLicenseKey.value()}`).toString('base64');
  const res = await fetch(`https://download.maxmind.com/geoip/databases/${edition}/download?suffix=tar.gz`, {
    headers: { Authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${edition}: download failed with HTTP ${res.status}`);
  const mmdb = extractMmdb(Buffer.from(await res.arrayBuffer()));
  if (!mmdb) throw new Error(`${edition}: archive holds no .mmdb file`);
  Reader.openBuffer(mmdb); // throws on a truncated or foreign file, so nothing broken is uploaded
  await privateBucket().file(path).save(mmdb, { contentType: 'application/octet-stream' });
  logger.info(`refreshGeoDatabases: ${edition} updated (${mmdb.length} bytes)`);
}

/** NIGHTLY job: re-downloads each database that is missing or older than 30 days; throws after trying all of them if one failed. */
export async function refreshGeoDatabases(): Promise<void> {
  const failures: string[] = [];
  for (const { edition, path } of DATABASES) {
    if (await isFresh(path)) continue;
    try {
      await refreshOne(edition, path);
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (failures.length) throw new Error(`refreshGeoDatabases: ${failures.join('; ')}`);
}
