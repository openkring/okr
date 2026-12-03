import { Injector } from '@angular/core';

import { AvatarInfo } from '@okr/shared-models';

import { TripStore } from './trip.store';

/**
 * «Schaden melden» outside the Logbuch: the boat lists (rboat/all, ownership/scsBoats) offer the same
 * report as the trip ActionSheet, prefilled with the chosen boat. They reach it through the
 * BOAT_DAMAGE_REPORTER loader token (@okr/resource-ui), so they do not depend on this lib.
 *
 * TripStore is component-scoped, so a short-lived one is built below the caller's injector and
 * destroyed once the report (and its optional lock) is done.
 */
export async function reportBoatDamage(injector: Injector, boat: AvatarInfo): Promise<void> {
  const child = Injector.create({ providers: [TripStore], parent: injector, name: 'reportBoatDamage' });
  try {
    const store = child.get(TripStore);
    await store.reportDamage(store.currentUser(), undefined, boat);
  } finally {
    child.destroy();
  }
}
