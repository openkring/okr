// Geo lookup of a client IP (spec 1.228): country + autonomous system, from the MaxMind GeoLite2
// databases that refreshGeoDatabases keeps in the default bucket. Fail-open by design: a missing
// database, a private address or a corrupt file yields EMPTY_GEO, never an exception.
import { AddressNotFoundError, Reader, type ReaderModel } from '@maxmind/geoip2-node';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions/v2';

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

/**
 * Derive a best-effort client IP. Behind the GCP front end the real client IP is
 * appended to X-Forwarded-For, so the leftmost token is client-controllable and
 * only suitable for coarse, best-effort throttling — never as a security
 * boundary. Pair per-IP limits with a global backstop.
 */
export function clientIpOf(raw: { headers: Record<string, string | string[] | undefined>; ip?: string }): string {
  const fwd = raw.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  if (first) return first;
  return raw.ip || 'unknown';
}

interface Readers {
  country: ReaderModel;
  asn: ReaderModel;
}

let readers: Promise<Readers | undefined> | undefined;
let failedAt = 0;

async function openReader(path: string): Promise<ReaderModel> {
  const [buffer] = await getStorage().bucket().file(path).download();
  return Reader.openBuffer(buffer);
}

async function loadReaders(): Promise<Readers | undefined> {
  try {
    const [country, asn] = await Promise.all([openReader(GEO_COUNTRY_PATH), openReader(GEO_ASN_PATH)]);
    return { country, asn };
  } catch (e) {
    failedAt = Date.now();
    logger.warn('geoLookup: GeoIP databases not available', { error: e instanceof Error ? e.message : String(e) });
    return undefined;
  }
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
    const r = await getReaders();
    if (!r) return EMPTY_GEO;
    const geo: Geo = { ...EMPTY_GEO };
    try {
      geo.country = r.country.country(ip).country?.isoCode ?? '';
    } catch (e) {
      if (!(e instanceof AddressNotFoundError)) throw e;
    }
    try {
      const a = r.asn.asn(ip);
      geo.asn = a.autonomousSystemNumber ?? 0;
      geo.asnOrg = a.autonomousSystemOrganization ?? '';
    } catch (e) {
      if (!(e instanceof AddressNotFoundError)) throw e;
    }
    return geo;
  } catch (e) {
    logger.warn('geoLookup failed', { error: e instanceof Error ? e.message : String(e) });
    return EMPTY_GEO;
  }
}
