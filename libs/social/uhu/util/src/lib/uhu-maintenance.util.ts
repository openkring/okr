import { UhuRequestModel } from '@okr/shared-models';
import { getDayDiff } from '@okr/shared-util-core';
import { uhuStoreDate } from './uhu-rating.util';
import { UHU_LIMITS } from './uhu-request-state.util';

export type UhuMaintenanceAction = 'remindExpiry' | 'expire' | 'close' | 'deleteContact';

/** What the nightly job does with a request. The reminder fires on exactly one day, so it is sent once. */
export function getMaintenanceAction(request: UhuRequestModel, today: string): UhuMaintenanceAction | undefined {
  switch (request.state) {
    case 'requested': {
      if (!request.createdAt) return undefined;
      const age = getDayDiff(uhuStoreDate(request.createdAt), today);
      if (age >= UHU_LIMITS.expireDays) return 'expire';
      return age === UHU_LIMITS.expireDays - UHU_LIMITS.remindDaysBefore ? 'remindExpiry' : undefined;
    }
    case 'done':
      return request.doneAt && getDayDiff(uhuStoreDate(request.doneAt), today) >= UHU_LIMITS.closeAfterDays ? 'close' : undefined;
    case 'declined':
    case 'cancelled':
    case 'expired':
    case 'closed':
      return 'deleteContact';
    default:
      return undefined;
  }
}
