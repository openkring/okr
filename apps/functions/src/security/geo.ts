// Geo lookup of a client IP (spec 1.228): country + autonomous system, from the MaxMind GeoLite2
// databases that refreshGeoDatabases keeps in the PRIVATE bucket (the GeoLite2 EULA forbids
// redistribution; the default bucket is served publicly through imgix). Fail-open by design: a missing
// database, a slow download, a private address or a corrupt file yields EMPTY_GEO, never an exception.
import { AddressNotFoundError, Reader, type ReaderModel } from '@maxmind/geoip2-node';
import { logger } from 'firebase-functions/v2';
import { safeErrorCode } from '../_shared/error-code';
import { privateBucket } from '../_storage/private-bucket';
import { trustedClientIp } from '../forms/client-ip';

export interface Geo {
  country: string;
  asn: number;
  asnOrg: string;
}

export const EMPTY_GEO: Geo = { country: '', asn: 0, asnOrg: '' };

export const GEO_COUNTRY_PATH = 'security/geoip/GeoLite2-Country.mmdb';
export const GEO_ASN_PATH = 'security/geoip/GeoLite2-ASN.mmdb';

/** after a failed load, wait this long before asking storage again */
const RETRY_AFTER_MS = 10 * 60 * 1000;
/** a session never waits longer than this for the databases; the next call tries again */
export const GEO_LOAD_TIMEOUT_MS = 5_000;

/**
 * The client IP for the security rules: the rightmost PUBLIC X-Forwarded-For hop (the leftmost is
 * caller-controlled and would let an attacker pick their own country), else the socket address,
 * else 'unknown'. See forms/client-ip.ts.
 */
export function clientIpOf(raw: { headers: Record<string, string | string[] | undefined>; ip?: string }): string {
  return trustedClientIp(raw.headers['x-forwarded-for'], raw.ip);
}

interface Readers {
  country?: ReaderModel;
  asn?: ReaderModel;
}

let readers: Promise<Readers | undefined> | undefined;
let failedAt = 0;

async function openReader(path: string): Promise<ReaderModel | undefined> {
  try {
    const [buffer] = await privateBucket().file(path).download();
    return Reader.openBuffer(buffer);
  } catch (e) {
    logger.warn(`geoLookup: ${path} not available`, { error: e instanceof Error ? e.message : String(e) });
    return undefined;
  }
}

/** Country and ASN open independently: one missing database still leaves the other usable. */
async function loadReaders(): Promise<Readers | undefined> {
  const [country, asn] = await Promise.all([openReader(GEO_COUNTRY_PATH), openReader(GEO_ASN_PATH)]);
  if (!country && !asn) {
    failedAt = Date.now();
    return undefined;
  }
  if (!country || !asn) failedAt = Date.now(); // retry the missing half later
  return { country, asn };
}

function getReaders(): Promise<Readers | undefined> {
  if (readers && failedAt && Date.now() - failedAt >= RETRY_AFTER_MS) {
    readers = undefined;
    failedAt = 0;
  }
  readers ??= loadReaders();
  return readers;
}

/** test hook: forget the cached readers */
export function resetGeoCache(): void {
  readers = undefined;
  failedAt = 0;
}

/** Country and ASN of `ip`; EMPTY_GEO (or the half that is known) when it cannot be resolved. Never throws. */
export async function geoLookup(ip: string): Promise<Geo> {
  try {
    const pending = getReaders();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), GEO_LOAD_TIMEOUT_MS); });
    const r = await Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
    if (r === 'timeout') {
      if (readers === pending) resetGeoCache(); // the next call starts a fresh download
      logger.warn(`geoLookup: databases not loaded within ${GEO_LOAD_TIMEOUT_MS} ms`);
      return EMPTY_GEO;
    }
    if (!r) return EMPTY_GEO;
    const geo: Geo = { ...EMPTY_GEO };
    try {
      geo.country = r.country?.country(ip).country?.isoCode ?? '';
    } catch (e) {
      if (!(e instanceof AddressNotFoundError)) throw e;
    }
    try {
      const a = r.asn?.asn(ip);
      if (!a) return geo;
      geo.asn = a.autonomousSystemNumber ?? 0;
      geo.asnOrg = a.autonomousSystemOrganization ?? '';
    } catch (e) {
      if (!(e instanceof AddressNotFoundError)) throw e;
    }
    return geo;
  } catch (e) {
    logger.warn(`geoLookup failed (${safeErrorCode(e)})`); // the message may carry the IP
    return EMPTY_GEO;
  }
}
