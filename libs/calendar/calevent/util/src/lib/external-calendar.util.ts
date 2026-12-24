import { EXTERNAL_CALENDAR_ERROR_CODES, EXTERNAL_CALENDAR_ERROR_KEYS, ExternalCalendarErrorCode } from './calevent-i18n';

/**
 * The error code of a failed external-calendar callable. The functions throw `HttpsError(code, '<error code>')`, which
 * reaches the client as a FirebaseError whose `message` is that code; anything else (offline, App Check) is `unknown`.
 */
export function externalCalendarErrorCode(err: unknown): ExternalCalendarErrorCode {
  const message = typeof err === 'object' && err !== null && typeof (err as { message?: unknown }).message === 'string'
    ? (err as { message: string }).message.trim()
    : '';
  return (EXTERNAL_CALENDAR_ERROR_CODES as readonly string[]).includes(message) ? message as ExternalCalendarErrorCode : 'unknown';
}

/**
 * The error code behind a `CalendarModel.sourceError` key (`@calendar/calevent/feature.external.error.<code>`), so the
 * banner shows a resolved text; an unknown or empty key gives `undefined`.
 */
export function externalCalendarErrorCodeOfKey(key: string | undefined): ExternalCalendarErrorCode | undefined {
  if (!key) return undefined;
  const entry = Object.entries(EXTERNAL_CALENDAR_ERROR_KEYS).find(([, k]) => k === key);
  return entry ? entry[0] as ExternalCalendarErrorCode : 'unknown';
}

/** The host of the display address `https://<host>/…` (the full address never reaches the client). */
export function externalCalendarHost(sourceUrl: string | undefined): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec((sourceUrl ?? '').trim());
  return match ? match[1] : '';
}

/** One entry of the modal's «Gehört zu» select: `'tenant'` or `'group.<groupKey>'`, as the subscribe callable expects. */
export interface ExternalCalendarOwner {
  key: string;
  label: string;
}

/**
 * The owners a user may subscribe a calendar for (E6, mirrors `mayManageExternalCalendar` on the server): the tenant
 * for admin / privileged, plus every group the user administers. Empty = the user may not subscribe at all.
 */
export function externalCalendarOwners(
  mayManageTenant: boolean,
  tenantLabel: string,
  adminGroups: { key: string; name: string }[],
): ExternalCalendarOwner[] {
  const owners: ExternalCalendarOwner[] = mayManageTenant ? [{ key: 'tenant', label: tenantLabel }] : [];
  for (const g of adminGroups) {
    if (g.key && !g.key.includes('.') && !g.key.includes('/')) owners.push({ key: `group.${g.key}`, label: g.name || g.key });
  }
  return owners;
}
