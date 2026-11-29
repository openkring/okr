import { Injectable } from '@angular/core';

import { activeFirebaseApp } from '@okr/shared-config';
import { OnlineMeetingTokenResponse } from '@okr/shared-util-core';

/**
 * Client side of online meetings (spec 1.184 §7): fetches the join pass from the `getOnlineMeetingToken`
 * callable (App Check enforced, `europe-west6`). The call view and its new-tab fallback live in `libs/video`.
 *
 * Same convention as `CalendarFeedService`: a dynamic `import('firebase/functions')`, so the service is
 * safe to construct during SSR and the functions SDK is not bound into the eager bundle by this file.
 * The callable is bound to `activeFirebaseApp()`, not the `[DEFAULT]` app: in runtime mode (portal,
 * spec 1.179) there is no default app.
 */
@Injectable({ providedIn: 'root' })
export class OnlineMeetingService {
  /**
   * Asks the server for a pass to the event's room. A refusal comes back as `{ ok: false, reason }`;
   * network, App Check or auth errors throw — the caller decides how to show them.
   */
  public async getToken(calEventKey: string): Promise<OnlineMeetingTokenResponse> {
    const { getFunctions, httpsCallable } = await import('firebase/functions');
    const fn = httpsCallable<{ calEventKey: string }, OnlineMeetingTokenResponse>(
      getFunctions(activeFirebaseApp(), 'europe-west6'), 'getOnlineMeetingToken');
    return (await fn({ calEventKey })).data;
  }
}
