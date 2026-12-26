// Place of an IP address from the MaxMind GeoLite2 City database, which refreshGeoDatabases keeps in the
// PRIVATE bucket. Kept apart from geo.ts on purpose: the file is about 60 MB, and only functions with
// enough memory may load it.
import { AddressNotFoundError, Reader, type ReaderModel } from '@maxmind/geoip2-node';
import { logger } from 'firebase-functions/v2';
import type { JournalVisitPlace } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { privateBucket } from '../_storage/private-bucket';
import { isPublicIp } from '../forms/client-ip';

export const GEO_CITY_PATH = 'security/geoip/GeoLite2-City.mmdb';
/** a lookup never waits longer than this for the database */
export const CITY_LOAD_TIMEOUT_MS = 30_000;
/** after a failed load, lookups answer undefined for this long, so a list of addresses costs one download */
export const CITY_RETRY_AFTER_MS = 60_000;

let reader: ReaderModel | undefined;
let loading: Promise<ReaderModel | undefined> | undefined;
let failedAt = 0;

/** A download that outlives the timeout still fills `reader` when it arrives. */
async function loadReader(): Promise<ReaderModel | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('load timeout'), { code: 'timeout' })), CITY_LOAD_TIMEOUT_MS);
  });
  try {
    const download = privateBucket().file(GEO_CITY_PATH).download().then(([buffer]) => (reader = Reader.openBuffer(buffer)));
    return await Promise.race([download, timeout]);
  } catch (e) {
    failedAt = Date.now();
    logger.warn(`cityLookup: ${GEO_CITY_PATH} not available (${safeErrorCode(e)})`);
    return reader; // it may have arrived meanwhile
  } finally {
    clearTimeout(timer);
  }
}

/** One download for all parallel calls. */
function getReader(): Promise<ReaderModel | undefined> {
  if (reader) return Promise.resolve(reader);
  if (failedAt && Date.now() - failedAt >= CITY_RETRY_AFTER_MS) {
    loading = undefined;
    failedAt = 0;
  }
  loading ??= loadReader();
  return loading;
}

/** test hook: forget the cached reader */
export function resetCityCache(): void {
  reader = undefined;
  loading = undefined;
  failedAt = 0;
}

/** Empty strings = the database does not know the address. undefined = no database now, try again later. Never throws. */
export async function cityLookup(ip: string): Promise<JournalVisitPlace | undefined> {
  // empty, 'unknown', private or malformed (a zone id too): no database will ever know it
  if (ip.includes('%') || !isPublicIp(ip)) return { city: '', country: '' };
  try {
    const record = (await getReader())?.city(ip);
    if (!record) return undefined;
    const place: JournalVisitPlace = {
      city: record.city?.names?.de ?? record.city?.names?.en ?? '',
      country: record.country?.isoCode ?? '',
    };
    // Firestore rejects undefined: absent coordinates are left out
    const { latitude, longitude } = record.location ?? {};
    if (latitude !== undefined) place.latitude = latitude;
    if (longitude !== undefined) place.longitude = longitude;
    return place;
  } catch (e) {
    if (e instanceof AddressNotFoundError) return { city: '', country: '' };
    logger.warn(`cityLookup failed (${safeErrorCode(e)})`); // the message may carry the IP
    return undefined;
  }
}
