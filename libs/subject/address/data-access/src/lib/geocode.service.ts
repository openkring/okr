import { Injectable, inject } from '@angular/core';

import { activeFirebaseApp } from '@okr/shared-config';
import { AddressModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';

import { stringifyAddress } from '@okr/subject-address-util';

export interface GeoCoordinates {
  lat: number;
  lng: number;
}

@Injectable({
  providedIn: 'root'
})
export class GeocodingService {
  private readonly alertService = inject(AlertService);

  /**
   * Convert an address to latitude and longitude coordinates (Google Maps, through the Cloud Function `geocodeAddress`)
   * @param address in stringified format or as an AddressModel
   * @returns latitude and longitude coordinates as numbers
   */
  public async geocodeAddress(address: AddressModel | string): Promise<GeoCoordinates | undefined> {
    if (!address) return undefined;
    let addressStr = '';
    if (typeof address === 'string') {
      addressStr = address; 
    } else {      // address is of type AddressModel
      if (address.addressChannel !== 'postal') return undefined;
      addressStr = stringifyAddress(address);
    }

    const result = await this.geocodeQuiet(addressStr);
    if (!result) this.alertService.error('Address not found');
    return result;
  }

  /**
   * Quiet variant of geocodeAddress: no alert and no console output (the address is personal data).
   * Callers show their own message.
   * @param address stringified address
   * @returns coordinates, or undefined on zero results or any failure
   */
  public async geocodeQuiet(address: string): Promise<GeoCoordinates | undefined> {
    if (!address) return undefined;
    try {
      // dynamic: keeps firebase/functions out of the eager bundle of every page that shows an address
      const { getFunctions, httpsCallable } = await import('firebase/functions');
      const fn = httpsCallable<{ address: string }, { data: GeoCoordinates | null }>(
        getFunctions(activeFirebaseApp(), 'europe-west6'), 'geocodeAddress');
      const location = (await fn({ address })).data?.data;
      return location ? { lat: location.lat, lng: location.lng } : undefined;
    } catch {
      return undefined;
    }
  }
}
