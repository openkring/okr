import { HttpsError, CallableRequest } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions/v2';
import { getFirestore } from 'firebase-admin/firestore';
import axios from 'axios';

import { onSecureCall } from '../_shared/secure-call';
import { canUseFlightTracker } from '@okr/tenant-util';
import type { UserModel } from '@okr/shared-models';
const aviationApiKey = defineSecret('AVIATIONSTACK_APIKEY');
const AVIATION_BASE = 'https://api.aviationstack.com/v1';

export interface FlightInfoRequest {
  flightNumber: string; // e.g. "LX1234"
  date: string;         // YYYY-MM-DD
}

export interface FlightEndpoint {
  airport: string;
  iata: string;
  terminal?: string;
  gate?: string;
  delay?: number;
  scheduled?: string;
  estimated?: string;
  lat?: number;
  lng?: number;
}

export interface FlightAircraft {
  registration?: string;
  iata?: string;
  icao24?: string;
}

export interface FlightLivePosition {
  latitude: number;
  longitude: number;
  altitude: number;
  direction: number;
  speed_horizontal: number;
}

export interface FlightInfoResponse {
  flightNumber: string;
  status: string; // 'scheduled' | 'active' | 'landed' | 'cancelled' | 'unknown'
  departure: FlightEndpoint;
  arrival: FlightEndpoint;
  aircraft?: FlightAircraft;
  live?: FlightLivePosition;
}

async function resolveAirportCoords(
  iata: string,
  key: string
): Promise<{ lat: number; lng: number } | undefined> {
  const db = getFirestore();
  const snap = await db.collection('locations').doc(iata).get();
  if (snap.exists) {
    const d = snap.data();
    if (d?.latitude != null && d?.longitude != null) {
      return { lat: d.latitude, lng: d.longitude };
    }
    return undefined; // document exists but no coords — don't overwrite
  }
  try {
    const { data } = await axios.get(`${AVIATION_BASE}/airports`, {
      params: { access_key: key, search: iata, limit: 1 },
    });
    const airport = data?.data?.[0];
    if (!airport?.latitude || !airport?.longitude) return undefined;
    const lat = parseFloat(airport.latitude);
    const lng = parseFloat(airport.longitude);
    if (isNaN(lat) || isNaN(lng)) return undefined;
    // Cache without okey (stripped per project convention — re-attached on read)
    await db.collection('locations').doc(iata).set({
      type: 'airport',
      tenants: ['_global'],
      name: airport.airport_name ?? iata,
      latitude: lat,
      longitude: lng,
      isArchived: false,
      tags: '',
      index: iata.toLowerCase(),
      address: '',
      placeId: '',
      what3words: '',
      seaLevel: 0,
      speed: 0,
      direction: 0,
      distance: 0,
      notes: '',
    });
    return { lat, lng };
  } catch (err: unknown) {
    logger.warn(`resolveAirportCoords: failed for ${iata}`, { err: String(err) });
    return undefined;
  }
}

async function fetchLivePosition(icao24: string): Promise<FlightLivePosition | undefined> {
  try {
    const { data } = await axios.get('https://opensky-network.org/api/states/all', {
      params: { icao24: icao24.toLowerCase() },
      timeout: 12000,
    });
    const state = data?.states?.[0];
    logger.info('fetchLivePosition', { icao24, stateCount: data?.states?.length ?? 0, state });
    if (!state || state[8] === true) return undefined; // no data or on ground
    const lng: number | null = state[5];
    const lat: number | null = state[6];
    if (lat == null || lng == null) return undefined;
    const altM: number | null = state[13] ?? state[7];
    const speedMs: number | null = state[9];
    const track: number | null = state[10];
    return {
      latitude: lat,
      longitude: lng,
      altitude: altM != null ? Math.round(altM * 3.28084) : 0,
      direction: track ?? 0,
      speed_horizontal: speedMs != null ? Math.round(speedMs * 1.94384) : 0,
    };
  } catch (err: unknown) {
    logger.warn('fetchLivePosition: OpenSky failed', { err: String(err) });
    return undefined;
  }
}

export const getFlightInfo = onSecureCall('getFlightInfo',
  {
    region: 'europe-west6',
    enforceAppCheck: true,
    secrets: [aviationApiKey],
  },
  async (request: CallableRequest<FlightInfoRequest>): Promise<FlightInfoResponse> => {
    // 2.109: the paid aviation API is not open to every member: content admins, plus the registered users of the
    // tenants in FLIGHTTRACKER_MEMBER_TENANTS. Same rule as the route guard. Roles and tenants come from
    // users/{uid} — no role claims are minted.
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'User must be authenticated');
    const user = (await getFirestore().collection('users').doc(uid).get()).data() as UserModel | undefined;
    if (!canUseFlightTracker(user)) {
      logger.warn('getFlightInfo: refused', { uid });
      throw new HttpsError('permission-denied', 'No access to the flight tracker.');
    }
    const { flightNumber, date } = request.data;
    if (!flightNumber?.trim() || !date?.trim()) {
      throw new HttpsError('invalid-argument', 'flightNumber and date are required');
    }

    const key = aviationApiKey.value();
    logger.info('getFlightInfo', { flightNumber, date });

    let flightRaw: any;
    try {
      const { data } = await axios.get(`${AVIATION_BASE}/flights`, {
        params: {
          access_key: key,
          flight_iata: flightNumber.trim()
        },
      });
      flightRaw = data;
    } catch (err: unknown) {
      logger.error('getFlightInfo: flights API error', { err: String(err) });
      throw new HttpsError('internal', 'Flight data service error');
    }

    const flight = flightRaw?.data?.[0];
    if (!flight) {
      logger.info('getFlightInfo: no results', { flightNumber, date });
      throw new HttpsError('not-found', 'Flight not found');
    }

    const dep = flight.departure ?? {};
    const arr = flight.arrival ?? {};

    const [depCoords, arrCoords] = await Promise.all([
      dep.iata ? resolveAirportCoords(dep.iata, key) : Promise.resolve(undefined),
      arr.iata ? resolveAirportCoords(arr.iata, key) : Promise.resolve(undefined),
    ]);

    const result: FlightInfoResponse = {
      flightNumber: flight.flight?.iata ?? flightNumber,
      status: flight.flight_status ?? 'unknown',
      departure: {
        airport: dep.airport ?? '',
        iata: dep.iata ?? '',
        terminal: dep.terminal ?? undefined,
        gate: dep.gate ?? undefined,
        delay: dep.delay ?? undefined,
        scheduled: dep.scheduled ?? undefined,
        estimated: dep.estimated ?? undefined,
        lat: depCoords?.lat,
        lng: depCoords?.lng,
      },
      arrival: {
        airport: arr.airport ?? '',
        iata: arr.iata ?? '',
        terminal: arr.terminal ?? undefined,
        gate: arr.gate ?? undefined,
        delay: arr.delay ?? undefined,
        scheduled: arr.scheduled ?? undefined,
        estimated: arr.estimated ?? undefined,
        lat: arrCoords?.lat,
        lng: arrCoords?.lng,
      },
    };

    if (flight.aircraft) {
      result.aircraft = {
        registration: flight.aircraft.registration ?? undefined,
        iata: flight.aircraft.iata ?? undefined,
        icao24: flight.aircraft.icao24 ?? undefined,
      };
    }

    logger.info('getFlightInfo: raw live+aircraft', { live: flight.live, aircraft: flight.aircraft });

    if (flight.aircraft?.icao24) {
      result.live = await fetchLivePosition(flight.aircraft.icao24) ?? undefined;
    }
    if (!result.live && flight.live?.latitude != null && flight.live?.longitude != null) {
      const lat = Number(flight.live.latitude);
      const lng = Number(flight.live.longitude);
      // Reject null-island (0,0) and implausible coordinates
      if (!isNaN(lat) && !isNaN(lng) && (Math.abs(lat) > 0.5 || Math.abs(lng) > 0.5)) {
        result.live = {
          latitude: lat,
          longitude: lng,
          altitude: flight.live.altitude ?? 0,
          direction: flight.live.direction ?? 0,
          speed_horizontal: flight.live.speed_horizontal ?? 0,
        };
      } else {
        logger.warn('getFlightInfo: AviationStack live coords rejected', { lat, lng });
      }
    }

    logger.info('getFlightInfo: done', { flightNumber: result.flightNumber, status: result.status, live: result.live });
    return result;
  }
);
