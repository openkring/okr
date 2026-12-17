import type { DbQuery } from '@okr/shared-models';
import { createdAtBounds, type SecurityEventFilter } from '@okr/security-event-util';

/** The server part of the list filter: what the Firestore query can answer with one index. */
export type SecurityEventQueryFilter = Pick<SecurityEventFilter, 'status' | 'severity' | 'from' | 'to'>;

/**
 * The Firestore query of the event list. The indexes are (status, createdAt desc) and (severity, createdAt desc),
 * so the query carries at most ONE equality: the status if it is set, else the severity. A range on createdAt
 * fits both indexes (and the automatic single-field index when there is no equality). Every other filter
 * (type, the second equality, search) is applied on the client by `filterSecurityEvents`.
 * Order: createdAt descending (passed separately to searchData).
 */
export function securityEventListQuery(filter: SecurityEventQueryFilter): DbQuery[] {
  const query: DbQuery[] = [];
  if (filter.status !== 'all') query.push({ key: 'status', operator: '==', value: filter.status });
  else if (filter.severity !== 'all') query.push({ key: 'severity', operator: '==', value: filter.severity });
  const { min, max } = createdAtBounds(filter.from, filter.to);
  if (min) query.push({ key: 'createdAt', operator: '>=', value: min });
  if (max) query.push({ key: 'createdAt', operator: '<=', value: max });
  return query;
}

/** The header counts' query: every open event (index status, createdAt desc). */
export function securityEventOpenQuery(): DbQuery[] {
  return [{ key: 'status', operator: '==', value: 'open' }];
}

/** Activities of one uid or one ip in an ISO window (indexes (uid, at desc) and (ip, at desc)). */
export function securityActivityQuery(field: 'uid' | 'ip', value: string, from: string, to: string): DbQuery[] {
  return [
    { key: field, operator: '==', value },
    { key: 'at', operator: '>=', value: from },
    { key: 'at', operator: '<=', value: to },
  ];
}
