import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { canUseFlightTracker } from '@okr/tenant-util';
import type { UserModel } from '@okr/shared-models';

import { makeGatewayHandler } from '../_gateway/gateway';
import { airTrafficAdapter } from '../_gateway/adapters/air-traffic';
import { onSecureCall } from '../_shared/secure-call';
import { tenantFeatures } from '../contacts-dav/dav-auth';

const BLOCK = 'mobility';
const handler = makeGatewayHandler(airTrafficAdapter);

/**
 * A registered user of a tenant that has the flight tracker. The block is checked here too, not only in the route: adsb.lol
 * was told that the feature is on for one organisation only.
 */
export async function assertAirTrafficAccess(uid: string | undefined): Promise<void> {
  if (!uid) throw new HttpsError('unauthenticated', 'User must be authenticated');
  const db = getFirestore();
  const user = (await db.collection('users').doc(uid).get()).data() as UserModel | undefined;
  if (canUseFlightTracker(user)) {
    for (const tenantId of user?.tenants ?? []) {
      if ((await tenantFeatures(db, tenantId)).has(BLOCK)) return;
    }
  }
  throw new HttpsError('permission-denied', 'No access to the flight tracker.');
}

/** The aircraft around a map position (adsb.lol). In: `{ lat, lng }`; out: the gateway envelope with `AirTraffic`. */
export const getAirTraffic = onSecureCall('getAirTraffic',
  { region: 'europe-west6', enforceAppCheck: true, secrets: airTrafficAdapter.secrets },
  async (request: CallableRequest) => {
    await assertAirTrafficAccess(request.auth?.uid);
    return handler(request);
  }
);
