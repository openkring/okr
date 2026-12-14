// Known networks per user (spec 1.228 §3.2): the countries, ASNs and device fingerprints seen in the
// last 90 days, with firstSeen / lastSeen (ISO 8601 UTC). Drives the newNet / newDevice rules.
// Server-only: no client access at all.
import { getFirestore } from 'firebase-admin/firestore';
import { KnownNetworksCollection } from '@okr/shared-models';

/** Entries not seen for this long are dropped (spec 1.228 §3.2, retention). */
export const KNOWN_NETWORK_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

interface Seen { firstSeen: string; lastSeen: string }
type AsnEntry = Seen & { asn: number };
type DeviceEntry = Seen & { device: string };
type CountryEntry = Seen & { country: string };

interface KnownNetworksDoc {
  asns: AsnEntry[];
  devices: DeviceEntry[];
  countries: CountryEntry[];
}

const fresh = <T extends Seen>(entries: unknown, now: string): T[] => {
  if (!Array.isArray(entries)) return [];
  const cutoff = Date.parse(now) - KNOWN_NETWORK_RETENTION_MS;
  return (entries as T[]).filter((e) => typeof e?.lastSeen === 'string' && Date.parse(e.lastSeen) >= cutoff);
};

/** Adds `value` (or moves its lastSeen to `now`) in a list that is already pruned. Pure. */
function touch<K extends string, V>(entries: (Seen & Record<K, V>)[], key: K, value: V, now: string): (Seen & Record<K, V>)[] {
  const hit = entries.find((e) => e[key] === value);
  if (hit) return entries.map((e) => (e === hit ? { ...e, lastSeen: now } : e));
  return [...entries, { [key]: value, firstSeen: now, lastSeen: now } as Seen & Record<K, V>];
}

/** The ASNs and device fingerprints of `uid` seen in the last 90 days (both empty for a first-ever session). */
export async function loadKnownNetworks(uid: string, now = new Date().toISOString()): Promise<{ asns: number[]; devices: string[] }> {
  const snap = await getFirestore().collection(KnownNetworksCollection).doc(uid).get();
  if (!snap.exists) return { asns: [], devices: [] };
  return {
    asns: fresh<AsnEntry>(snap.get('asns'), now).map((e) => e.asn),
    devices: fresh<DeviceEntry>(snap.get('devices'), now).map((e) => e.device),
  };
}

/**
 * Merges the network and device of a session into `known-networks/{uid}` with lastSeen = `now` and
 * drops every entry older than 90 days. An unknown ASN (0), device ('') or country ('') is skipped.
 */
export async function rememberNetwork(uid: string, asn: number, device: string, now: string, country = ''): Promise<void> {
  const db = getFirestore();
  const ref = db.collection(KnownNetworksCollection).doc(uid);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = (snap.exists ? snap.data() : {}) as Partial<KnownNetworksDoc>;
    let asns = fresh<AsnEntry>(prev.asns, now);
    let devices = fresh<DeviceEntry>(prev.devices, now);
    let countries = fresh<CountryEntry>(prev.countries, now);
    if (asn > 0) asns = touch(asns, 'asn', asn, now);
    if (device) devices = touch(devices, 'device', device, now);
    if (country) countries = touch(countries, 'country', country, now);
    tx.set(ref, { asns, devices, countries, updatedAt: now } satisfies KnownNetworksDoc & { updatedAt: string });
  });
}
