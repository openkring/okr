/**
 * The «may change this calevent» rule, shared by the app (calevent-list) and Cloud Functions.
 * Pure and Angular-free: each caller resolves the facts from its own sources and this function
 * only combines them.
 */
export interface CaleventChangeFacts {
  isEventAdmin: boolean;
  isPrivileged: boolean;
  /** client only: the list is shown on a group page whose admin the user is (`groupAdmin` input) */
  isPageGroupAdmin: boolean;
  /** admin of a group that owns one of the event's calendars (`calendars/{k}.owner` = `group.<key>`) */
  isCalendarGroupAdmin: boolean;
  isCourseTrainer: boolean;
  isResponsible: boolean;
  /** imported from an external ICS feed (`isExternalCalevent`, spec 1.240): nobody may change it */
  isExternal: boolean;
}

export function mayChangeCalevent(f: CaleventChangeFacts): boolean {
  if (f.isExternal) return false;
  return (
    f.isEventAdmin ||
    f.isPrivileged ||
    f.isPageGroupAdmin ||
    f.isCalendarGroupAdmin ||
    f.isCourseTrainer ||
    f.isResponsible
  );
}
