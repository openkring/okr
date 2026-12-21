import { HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';

import { checkAppCheckToken, isRegisterLocation } from '@okr/shared-util-functions';
import { AppConfigCollection, FeatureRolloutCollection } from '@okr/shared-models';
import { effectiveFeatures, FEATURE_BLOCKS, type FeatureRollout } from '@okr/tenant-util';
import { MAX_WEATHER_PLACES } from '@okr/weather-util';

import { onSecureCall } from '../_shared/secure-call';
import { fetchLocationForecast } from './fetch-weather';
import { LocationDoc, WEATHER_TAG, hasWeatherTag, hoursSince } from './weather.util';
import { toStoreDate } from '../srv/zurich-time';
import { checkRateLimit } from '../publicApi/rateLimit';

export interface AddWeatherPlaceRequest {
  locationKey: string;
}

/** `fetched`: forecast written now · `fresh`: a recent forecast exists · `failed`: Open-Meteo did not answer (the next run retries). */
export type AddWeatherPlaceResult = { status: 'fetched' | 'fresh' | 'failed' };

/** A forecast younger than this is not fetched again: a place added twice costs one request. */
export const FRESH_HOURS = 0.25;

/** Calls per user and window: «Orte ändern» adds one place per tap, ten at most. */
export const ADD_PLACE_WINDOW = { limit: 20, windowMs: 60 * 60_000 };

/** Whether this key may still go on a list of `keys` (pure): already on it, or the list has room. */
export function hasRoomFor(keys: unknown, key: string): boolean {
  const list = Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : [];
  return list.includes(key) || list.length < MAX_WEATHER_PLACES;
}

export type WeatherPlaceVerdict =
  | { ok: true; addTag: boolean }
  | { ok: false; code: 'not-found' | 'permission-denied' | 'failed-precondition'; reason: string };

/**
 * Decides whether a user may put a location on their weather page (pure). The location must be
 * readable by the caller's tenant (its own or a shared `system` place), never an address-register
 * location (a home's coordinates must not reach the weather provider), and must have coordinates.
 */
export function judgeWeatherPlace(
  location: (Partial<LocationDoc> & { isArchived?: boolean }) | undefined, callerTenantId: string,
): WeatherPlaceVerdict {
  if (!location || location.isArchived) return { ok: false, code: 'not-found', reason: 'location not found' };
  if (isRegisterLocation(location)) return { ok: false, code: 'failed-precondition', reason: 'register location' };
  const tenants = location.tenants ?? [];
  if (!callerTenantId || !(tenants.includes(callerTenantId) || tenants.includes('system'))) {
    return { ok: false, code: 'permission-denied', reason: 'location of another tenant' };
  }
  if (!Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)) {
    return { ok: false, code: 'failed-precondition', reason: 'location without coordinates' };
  }
  // Only the tenant's own places are tagged for the scheduled fetch. A shared `system` place belongs to every
  // tenant: one member's request must not add it to the nightly fetch for good, so it is fetched once now.
  const addTag = tenants.includes(callerTenantId) && !hasWeatherTag(location.tags);
  return { ok: true, addTag };
}

/** The tags string with the weather tag appended (comma-separated, like every location tag list). */
export function withWeatherTag(tags: string | undefined): string {
  const list = (tags ?? '').split(',').map((t) => t.trim()).filter(Boolean);
  return hasWeatherTag(tags) ? list.join(',') : [...list, WEATHER_TAG].join(',');
}

/**
 * «Orte ändern» on the weather page (2026-12-21): a member adds a place. The scheduled `weatherFetch`
 * only covers weather-tagged places and runs on the hour, so this tags the place and fetches its
 * forecast at once, so the new segment does not stay empty for up to four hours. The user's list
 * itself (`users/{uid}.weatherLocationKeys`) is written by the client.
 */
export const addWeatherPlace = onSecureCall<AddWeatherPlaceRequest, Promise<AddWeatherPlaceResult>>('addWeatherPlace',
  { region: 'europe-west6', memory: '256MiB', timeoutSeconds: 60, enforceAppCheck: true },
  async (request) => {
    checkAppCheckToken(request, 'addWeatherPlace');
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'sign in first');
    const locationKey = request.data?.locationKey;
    if (typeof locationKey !== 'string' || !locationKey) throw new HttpsError('invalid-argument', 'locationKey required');

    const db = getFirestore();
    const user = (await db.collection('users').doc(uid).get()).data();
    const callerTenantId = (user?.['tenants'] as string[] | undefined)?.[0] ?? '';
    if (!callerTenantId) throw new HttpsError('permission-denied', 'no tenant');
    const [configSnap, rolloutSnap] = await Promise.all([
      db.collection(AppConfigCollection).doc(callerTenantId).get(), db.collection(FeatureRolloutCollection).get(),
    ]);
    const rollouts = rolloutSnap.docs.map((d) => ({ okey: d.id, ...d.data() }) as FeatureRollout);
    const enabled = effectiveFeatures({ catalogue: FEATURE_BLOCKS, rollouts, tenantId: callerTenantId,
      enabled: configSnap.get('enabledFeatures') as string[] | undefined });
    if (!enabled.has('weather')) throw new HttpsError('failed-precondition', 'weather block not enabled');
    // The client saves the list after this call: the key is either on it already or must fit.
    if (!hasRoomFor(user?.['weatherLocationKeys'], locationKey)) throw new HttpsError('resource-exhausted', 'place list full');
    const limit = await checkRateLimit('addWeatherPlace', uid, ADD_PLACE_WINDOW);
    if (!limit.allowed) throw new HttpsError('resource-exhausted', 'too many places added', { retryAfterMs: limit.retryAfterMs });
    const ref = db.collection('locations').doc(locationKey);
    const data = (await ref.get()).data() as Partial<LocationDoc> | undefined;
    const verdict = judgeWeatherPlace(data, callerTenantId);
    if (!verdict.ok) throw new HttpsError(verdict.code, verdict.reason);

    if (verdict.addTag) await ref.update({ tags: withWeatherTag(data?.tags) });
    const location = { ...(data as LocationDoc), okey: locationKey };

    const now = new Date();
    const stamp = (await db.collection('weather').doc(`${locationKey}-${toStoreDate(now)}`).get()).data()?.['fetchedAt'] as string | undefined;
    if (hoursSince(stamp, now) < FRESH_HOURS) return { status: 'fresh' };
    return { status: (await fetchLocationForecast(db, location, now, 'addWeatherPlace')) ? 'fetched' : 'failed' };
  },
);
