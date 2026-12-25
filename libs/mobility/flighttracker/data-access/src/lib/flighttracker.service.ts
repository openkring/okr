import { Injectable } from '@angular/core';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { activeFirebaseApp } from '@okr/shared-config';
import type { AirTraffic, AirTrafficCell } from '@okr/mobility-flighttracker-util';

export interface FlightInfoRequest {
  flightNumber: string;
  date: string;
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
  status: string;
  departure: FlightEndpoint;
  arrival: FlightEndpoint;
  aircraft?: FlightAircraft;
  live?: FlightLivePosition;
}

/** The gateway envelope of `getAirTraffic`. */
export interface AirTrafficResponse {
  data: AirTraffic;
  sourceTimestamp: string | null;
}

@Injectable({ providedIn: 'root' })
export class FlightTrackerService {
  public async getFlightInfo(flightNumber: string, date: string): Promise<FlightInfoResponse> {
    const fn = httpsCallable<FlightInfoRequest, FlightInfoResponse>(
      getFunctions(activeFirebaseApp(), 'europe-west6'),
      'getFlightInfo'
    );
    const { data } = await fn({ flightNumber, date });
    return data;
  }

  /** The aircraft around a grid point (`airTrafficCell`), from adsb.lol through our own server. */
  public async getAirTraffic(cell: AirTrafficCell): Promise<AirTrafficResponse> {
    const fn = httpsCallable<AirTrafficCell, AirTrafficResponse>(
      getFunctions(activeFirebaseApp(), 'europe-west6'),
      'getAirTraffic'
    );
    return (await fn(cell)).data;
  }
}
