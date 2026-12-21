#!/usr/bin/env node
/**
 * Backfills `locations.timezone` (spec 3.65, Uhr / Weltuhr).
 *
 * New and edited locations get their IANA zone from the `getTimezone` callable on save
 * (`TimezoneService.fill` in libs/geo/location/data-access). This one-off fills the locations
 * that existed before: every location with coordinates and an empty `timezone`.
 *
 *   GMAP_KEY=… node scripts/backfill-location-timezone.mjs            dry run: count + sample lookups
 *   GMAP_KEY=… node scripts/backfill-location-timezone.mjs --write    write the zones
 *   … [--tenant <tenantId>]                                          only one tenant's locations
 *
 * The key is read from the environment only — never pass it on a committed file. Lookups are
 * deduplicated on coordinates rounded to 2 decimals (≈ 1 km, the same rounding the gateway uses),
 * so a cluster of moorings costs one request. Uses Application Default Credentials against
 * project bkaiser-org, like the other backfill scripts. An existing zone is never overwritten.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const args = process.argv.slice(2);
const write = args.includes('--write');
const tenantIdx = args.indexOf('--tenant');
const tenantId = tenantIdx >= 0 ? args[tenantIdx + 1] : undefined;
const key = process.env.GMAP_KEY;
if (!key) {
  console.error('GMAP_KEY is not set (read it from Secret Manager into the environment, never into a file)');
  process.exit(2);
}

/** 2026-01-01T00:00:00Z — Google needs a timestamp; the zone id does not depend on it. */
const TIMESTAMP = 1_767_225_600;
const ZONE_RE = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/;

if (!getApps().length) initializeApp({ projectId: 'bkaiser-org' });
const db = getFirestore();

let query = db.collection('locations');
if (tenantId) query = query.where('tenants', 'array-contains', tenantId);
const snap = await query.get();

const hasCoords = (d) => {
  const { latitude, longitude } = d.data();
  return typeof latitude === 'number' && typeof longitude === 'number' && !(latitude === 0 && longitude === 0)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
};
const missing = snap.docs.filter((d) => !(d.data().timezone ?? '').length && hasCoords(d));
const cellOf = (d) => `${d.data().latitude.toFixed(2)},${d.data().longitude.toFixed(2)}`;
const cells = [...new Set(missing.map(cellOf))];
console.log(`${tenantId ?? 'all tenants'}: ${snap.size} locations, ${missing.length} without zone, ${cells.length} lookups`);

async function lookup(cell) {
  const url = `https://maps.googleapis.com/maps/api/timezone/json?location=${cell}&timestamp=${TIMESTAMP}&key=${key}`;
  const res = await fetch(url);
  const body = await res.json();
  if (body.status !== 'OK' || !ZONE_RE.test(body.timeZoneId ?? '')) {
    console.warn(`  ${cell}: ${body.status}${body.errorMessage ? ' — ' + body.errorMessage : ''}`);
    return undefined;
  }
  return body.timeZoneId;
}

if (!write) {
  for (const cell of cells.slice(0, 3)) console.log(`  sample ${cell} → ${await lookup(cell)}`);
  if (cells.length > 3) console.log(`  … ${cells.length - 3} more lookups (run with --write)`);
  process.exit(0);
}

const zones = new Map();
for (const cell of cells) zones.set(cell, await lookup(cell));

let batch = db.batch();
let inBatch = 0;
let written = 0;
for (const d of missing) {
  const zone = zones.get(cellOf(d));
  if (!zone) continue;
  batch.update(d.ref, { timezone: zone });
  inBatch++;
  written++;
  if (inBatch === 400) {
    await batch.commit();
    batch = db.batch();
    inBatch = 0;
  }
}
if (inBatch > 0) await batch.commit();
console.log(`${written} zones written, ${missing.length - written} left (lookup failed)`);
