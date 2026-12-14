import { logger } from 'firebase-functions/v2';
import axios from 'axios';
import * as admin from 'firebase-admin';

import { LocationDoc, OpenMeteoResponse, WEATHER_TAG, buildWeatherDocs, hoursSince, weatherLocationsOf, weatherTenantChunks } from './weather.util';
import { toStoreDate } from '../srv/zurich-time';

const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';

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
    const todayRef = db.collection('weather').doc(`${location.okey}-${toStoreDate(now)}`);
    const existing = await todayRef.get();
    const age = hoursSince(existing.data()?.['fetchedAt'] as string | undefined, now);
    if (age < intervalHours) { skipped++; continue; }

    try {
      const { data } = await axios.get<OpenMeteoResponse>(OPEN_METEO_URL, {
        params: {
          latitude: location.latitude,
          longitude: location.longitude,
          daily: DAILY_FIELDS,
          hourly: HOURLY_FIELDS,
          timezone: 'Europe/Zurich',
          forecast_days: FORECAST_DAYS,
        },
        timeout: 20_000,
      });

      const batch = db.batch();
      for (const doc of buildWeatherDocs(location, data, now)) {
        batch.set(db.collection('weather').doc(doc['okey'] as string), doc, { merge: true });
      }
      await batch.commit();
      fetched++;
    } catch (error) {
      // One bad location must not cost the others their update. The previous documents stay
      // readable and the widgets surface their age, which beats blanking the page.
      logger.error(`scheduledWeatherFetch: ${location.name} (${location.okey}) failed`, error);
    }
  }

  logger.info(`scheduledWeatherFetch: ${fetched} fetched, ${skipped} still fresh, interval ${intervalHours}h`);
}
