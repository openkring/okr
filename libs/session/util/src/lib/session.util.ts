import { SessionModel } from '@okr/shared-models';

export type SessionStatus = 'active' | 'stale' | 'orphaned' | 'ended';

/*-------------------------- search index --------------------------------*/
/**
 * Create a lowercased search index for a session: "userEmail browser os".
 * For anonymous sessions the (empty) email is dropped by the trim/normalisation.
 */
export function getSessionIndex(session: SessionModel): string {
  return `${session.userEmail} ${session.browser} ${session.os}`
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function getSessionIndexInfo(): string {
  return 'e:userEmail b:browser o:os';
}

/*-------------------------- runtime status ------------------------------*/
/** Parse a StoreDateTime (yyyyMMddHHmmss) into epoch millis (local time). */
function parseStoreDateTime(sdt: string): number {
  const y = +sdt.slice(0, 4), mo = +sdt.slice(4, 6) - 1, d = +sdt.slice(6, 8);
  const h = +sdt.slice(8, 10), mi = +sdt.slice(10, 12), s = +sdt.slice(12, 14);
  return new Date(y, mo, d, h, mi, s).getTime();
}

/**
 * Derive a session's runtime status from its activity and last heartbeat.
 * @param nowMs current time in millis (injected for testability)
 */
export function getSessionStatus(session: SessionModel, nowMs: number): SessionStatus {
  if (!session.isActive) return 'ended';
  if (!session.lastSeenAt || session.lastSeenAt.length < 14) return 'active';
  const ageMin = (nowMs - parseStoreDateTime(session.lastSeenAt)) / 60_000;
  if (ageMin > 30) return 'orphaned';
  if (ageMin > 10) return 'stale';
  return 'active';
}

/*-------------------------- logged-in users -----------------------------*/
export type LoggedInUser = {
  userKey: string;
  userEmail: string;
  startedAt: string;   // StoreDateTime of the most recent active session
};

/**
 * Derive the distinct users that are currently logged in, i.e. that have at least one
 * session with status 'active'. Anonymous sessions (no userKey) are ignored — they are
 * visitors, not logged-in users. A user with several active sessions (multiple tabs or
 * devices) appears once, represented by the most recently started session.
 * @param nowMs current time in millis (injected for testability)
 */
export function getLoggedInUsers(sessions: SessionModel[], nowMs: number): LoggedInUser[] {
  const byUser = new Map<string, LoggedInUser>();
  for (const session of sessions) {
    if (!session.userKey) continue;
    if (getSessionStatus(session, nowMs) !== 'active') continue;
    const previous = byUser.get(session.userKey);
    if (previous && previous.startedAt >= session.startedAt) continue;
    byUser.set(session.userKey, {
      userKey: session.userKey,
      userEmail: session.userEmail,
      startedAt: session.startedAt,
    });
  }
  return [...byUser.values()].sort((a, b) => a.userEmail.localeCompare(b.userEmail));
}

export function getSessionStatusColor(status: SessionStatus): string {
  switch (status) {
    case 'active': return 'success';
    case 'stale': return 'tertiary';
    case 'orphaned': return 'warning';
    case 'ended': return 'medium';
  }
}

/*-------------------------- sorting -------------------------------------*/
export type SessionSortField = 'status' | 'platform' | 'user' | 'started' | 'version';

/** Status order used for sorting: most alive first. */
export const SESSION_STATUS_ORDER: readonly SessionStatus[] = ['active', 'stale', 'orphaned', 'ended'];

/** Compare dotted version strings numerically ('1.9.0' < '1.10.0'); '' sorts before any version. */
export function compareSessionVersions(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const pa = a.split('.'), pb = b.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (parseInt(pa[i] ?? '0', 10) || 0) - (parseInt(pb[i] ?? '0', 10) || 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

/**
 * Return a sorted copy of the sessions. Ties fall back to startedAt descending (newest first),
 * so the order stays stable and meaningful within a group.
 * @param nowMs current time in millis (status is derived from it; injected for testability)
 */
export function sortSessions(sessions: SessionModel[], field: SessionSortField, ascending: boolean, nowMs: number): SessionModel[] {
  const dir = ascending ? 1 : -1;
  const statusRank = (s: SessionModel) => SESSION_STATUS_ORDER.indexOf(getSessionStatus(s, nowMs));
  const compare = (a: SessionModel, b: SessionModel): number => {
    switch (field) {
      case 'status': return statusRank(a) - statusRank(b);
      case 'platform': return `${a.os} ${a.browser}`.localeCompare(`${b.os} ${b.browser}`);
      // anonymous sessions (no email) sort after named users when ascending
      case 'user': return (a.userEmail || '￿').localeCompare(b.userEmail || '￿');
      case 'started': return a.startedAt.localeCompare(b.startedAt);
      case 'version': return compareSessionVersions(a.appVersion ?? '', b.appVersion ?? '');
    }
  };
  return [...sessions].sort((a, b) => (compare(a, b) * dir) || b.startedAt.localeCompare(a.startedAt));
}
