import { logger } from 'firebase-functions/v2';
import axios from 'axios';
import * as admin from 'firebase-admin';

import { LocationDoc, OpenMeteoMarineResponse, OpenMeteoResponse, WEATHER_TAG, buildWeatherDocs, hoursSince, weatherLocationsOf, weatherTenantChunks } from './weather.util';
import { toStoreDate } from '../srv/zurich-time';

const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const OPEN_METEO_MARINE_URL = 'https://marine-api.open-meteo.com/v1/marine';

/** Fallback when a tenant's app-config does not set `weatherIntervalHours`. */
const DEFAULT_INTERVAL_HOURS = 4;

/** Days of forecast to keep per location. */
const FORECAST_DAYS = 7;

const DAILY_FIELDS = [
  'weather_code', 'temperature_2m_min', 'temperature_2m_max',
  'precipitation_sum', 'precipitation_probability_max',
  'wind_speed_10m_max', 'wind_gusts_10m_max', 'sunshine_duration', 'sunrise', 'sunset',
].join(',');

const HOURLY_FIELDS = [
  'weather_code', 'is_day', 'temperature_2m', 'precipitation', 'precipitation_probability',
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'sunshine_duration',
].join(',');

const MARINE_DAILY_FIELDS = [
  'wave_height_max', 'wave_direction_dominant', 'wave_period_max', 'swell_wave_height_max',
].join(',');

const MARINE_HOURLY_FIELDS = [
  'wave_height', 'wave_direction', 'wave_period', 'swell_wave_height', 'swell_wave_period',
].join(',');

/** One day in ms — the interval gate also looks at tomorrow's document (see below). */
const DAY_MS = 86_400_000;

/**
 * Fetches the forecast for every weather-tagged location and writes one document per
 * location and day.
 *
 * Runs hourly and skips locations fetched more recently than the configured interval, so
 * `app-config.weatherIntervalHours` is changeable without a redeploy — a cron expression
 * would not be. A location shared by two tenants is fetched once.
 */
export async function runWeatherFetch(): Promise<void> {
  const db = admin.firestore();
  const now = new Date();

  // The shortest interval any tenant configured wins: one fetch serves them all, so
  // fetching too often for one tenant is cheaper than serving another stale data.
  const configs = await db.collection('app-config').get();
  const intervals = configs.docs
    .map((d) => Number(d.data()?.['weatherIntervalHours']))
    .filter((n) => Number.isFinite(n) && n > 0);
  const intervalHours = intervals.length ? Math.min(...intervals) : DEFAULT_INTERVAL_HOURS;

  // Never all locations (spec 1.229 §10): the ~14,000 shared `system` places would cost ~10 M reads a month. The
  // tenants' own locations are read per tenant (app-config ids); a shared place counts only when it carries the
  // weather tag, which adoption keeps as the doc's only tag, so `tags == WEATHER_TAG` finds it.
  const toDocs = (snap: admin.firestore.QuerySnapshot) => snap.docs.map((d) => ({ ...(d.data() as LocationDoc), okey: d.id }));
  const lists: LocationDoc[][] = [];
  for (const chunk of weatherTenantChunks(configs.docs.map((d) => d.id))) {
    lists.push(toDocs(await db.collection('locations').where('tenants', 'array-contains-any', chunk).get()));
  }
  lists.push(toDocs(await db.collection('locations').where('tags', '==', WEATHER_TAG).where('isArchived', '==', false).get()));
  const locations = weatherLocationsOf(lists);

  if (!locations.length) {
    logger.info(`scheduledWeatherFetch: no locations tagged ${WEATHER_TAG}`);
    return;
  }

  let fetched = 0;
  let skipped = 0;

  for (const location of locations) {
    // Documents are dated in the location's own zone. East of Zurich its today can already be
    // Zurich's tomorrow, so the Zurich-today document may not exist; then tomorrow's carries the stamp.
    let stamp: string | undefined;
    for (const date of [toStoreDate(now), toStoreDate(new Date(now.getTime() + DAY_MS))]) {
      stamp = (await db.collection('weather').doc(`${location.okey}-${date}`).get()).data()?.['fetchedAt'] as string | undefined;
      if (stamp) break;
    }
    const age = hoursSince(stamp, now);
    if (age < intervalHours) { skipped++; continue; }

    if (await fetchLocationForecast(db, location, now, 'scheduledWeatherFetch')) fetched++;
  }

  logger.info(`scheduledWeatherFetch: ${fetched} fetched, ${skipped} still fresh, interval ${intervalHours}h`);
}

/**
 * Fetches the forecast (and, where there is sea, the sea state) for ONE location and writes its
 * documents. Shared by the scheduled job and `addWeatherPlace`. Never throws: one bad location must
 * not cost the others their update, and the previous documents stay readable.
 * @returns true when the documents were written
 */
export async function fetchLocationForecast(
  db: admin.firestore.Firestore, location: LocationDoc, now: Date, caller: string,
): Promise<boolean> {
  try {
    const { data } = await axios.get<OpenMeteoResponse>(OPEN_METEO_URL, {
      params: {
        latitude: location.latitude,
        longitude: location.longitude,
        daily: DAILY_FIELDS,
        hourly: HOURLY_FIELDS,
        // The location's own zone: hours, sunrise and the document date are its wall clock.
        timezone: 'auto',
        forecast_days: FORECAST_DAYS,
      },
      timeout: 20_000,
    });

    // Sea state is a bonus: inland the API answers with nulls, and a failure here must not
    // cost the location its forecast. Then the documents are written without waves.
    let marine: OpenMeteoMarineResponse | undefined;
    try {
      ({ data: marine } = await axios.get<OpenMeteoMarineResponse>(OPEN_METEO_MARINE_URL, {
        params: {
          latitude: location.latitude,
          longitude: location.longitude,
          daily: MARINE_DAILY_FIELDS,
          hourly: MARINE_HOURLY_FIELDS,
          timezone: 'auto',
          forecast_days: FORECAST_DAYS,
        },
        timeout: 20_000,
      }));
    } catch (error) {
      logger.warn(`${caller}: marine ${location.name} (${location.okey}) failed`, error);
    }

    const batch = db.batch();
    for (const doc of buildWeatherDocs(location, data, now, marine)) {
      // `merge` merges the `daily` map key by key: without marine data, clear the previous run's
      // sea state explicitly, or yesterday's waves would sit next to today's hours (which have none).
      if (!marine) {
        const del = admin.firestore.FieldValue.delete();
        Object.assign(doc['daily'] as Record<string, unknown>,
          { waveHeightMax: del, waveDirection: del, wavePeriodMax: del, swellHeightMax: del });
      }
      batch.set(db.collection('weather').doc(doc['okey'] as string), doc, { merge: true });
    }
    await batch.commit();
    return true;
  } catch (error) {
    logger.error(`${caller}: ${location.name} (${location.okey}) failed`, error);
    return false;
  }
}
