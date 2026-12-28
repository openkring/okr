import type {
  SecurityActivityModel, SecurityEventHistoryEntry, SecurityEventModel, SecurityEventStatus, SecurityEventType, SecuritySeverity,
} from '@okr/shared-models';

import type { SecurityOperatorAction } from './security-event-i18n';

/**
 * Pure helpers of the operator page `/operator/security` (spec 1.228 §6.2): the list filter, the header
 * counts, the order of rows, history and activities, and the activity window of the detail.
 *
 * Time formats: `SecurityEventModel.createdAt` is a Zurich StoreDateTime (`yyyyMMddHHmmss`); activity `at`
 * and history `at` are ISO 8601 UTC with milliseconds.
 */

export type SecurityFilterValue<T extends string> = T | 'all';

export interface SecurityEventFilter {
  severity: SecurityFilterValue<SecuritySeverity>;
  type: SecurityFilterValue<SecurityEventType>;
  status: SecurityFilterValue<SecurityEventStatus>;
  /** StoreDate `yyyyMMdd`, inclusive; '' = open */
  from: string;
  /** StoreDate `yyyyMMdd`, inclusive; '' = open */
  to: string;
  /** free text over login name, ip, uid, person key, country and network */
  searchTerm: string;
}

/** The list starts on the last 30 days. */
export const SECURITY_LIST_DEFAULT_DAYS = 30;
/** The detail's activity timeline reaches this many days before and after the event. */
export const SECURITY_ACTIVITY_WINDOW_DAYS = 7;
/** The case-history note limit; mirrors NOTE_MAX of `handleSecurityEvent`. */
export const SECURITY_NOTE_LENGTH = 2000;

const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** A Date as StoreDate `yyyyMMdd` in local time. */
export function toStoreDate(date: Date): string {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

export function newSecurityEventFilter(today: Date = new Date()): SecurityEventFilter {
  const from = new Date(today.getTime() - SECURITY_LIST_DEFAULT_DAYS * DAY_MS);
  return { severity: 'all', type: 'all', status: 'all', from: toStoreDate(from), to: toStoreDate(today), searchTerm: '' };
}

/** The createdAt bounds of a StoreDate range: from 00:00:00 of `from` to 23:59:59 of `to`; '' = unbounded. */
export function createdAtBounds(from: string, to: string): { min: string; max: string } {
  return { min: from ? `${from}000000` : '', max: to ? `${to}235959` : '' };
}

/** Newest first by createdAt (StoreDateTime sorts as text); the okey breaks ties so the order is stable. */
export function sortEventsNewestFirst(events: readonly SecurityEventModel[]): SecurityEventModel[] {
  return [...events].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.okey.localeCompare(b.okey));
}

function matchesSearch(event: SecurityEventModel, term: string): boolean {
  if (!term) return true;
  const haystack = [event.loginName, event.ip, event.uid, event.personKey, event.country, event.asnOrg, String(event.asn || '')]
    .join(' ').toLowerCase();
  return haystack.includes(term);
}

/** Every filter of the page, applied to the loaded events, newest first. */
export function filterSecurityEvents(events: readonly SecurityEventModel[], filter: SecurityEventFilter): SecurityEventModel[] {
  const { min, max } = createdAtBounds(filter.from, filter.to);
  const term = filter.searchTerm.trim().toLowerCase();
  return sortEventsNewestFirst(events.filter((e) =>
    (filter.severity === 'all' || e.severity === filter.severity)
    && (filter.type === 'all' || e.type === filter.type)
    && (filter.status === 'all' || e.status === filter.status)
    && (!min || e.createdAt >= min)
    && (!max || e.createdAt <= max)
    && matchesSearch(e, term)));
}

/** The header counts: open events of severity high and medium. */
export function openSeverityCounts(events: readonly SecurityEventModel[]): { high: number; medium: number } {
  let high = 0;
  let medium = 0;
  for (const e of events) {
    if (e.status !== 'open') continue;
    if (e.severity === 'high') high++;
    else if (e.severity === 'medium') medium++;
  }
  return { high, medium };
}

/** The Ionic colour of a severity. */
export function severityColor(severity: SecuritySeverity): string {
  switch (severity) {
    case 'high': return 'danger';
    case 'medium': return 'warning';
    case 'low': return 'primary';
    default: return 'medium';
  }
}

/** Who or what an event is about: the login name, else the IP, else the uid. */
export function securityEventSubject(event: Pick<SecurityEventModel, 'loginName' | 'ip' | 'uid'>): string {
  return event.loginName || event.ip || event.uid || '';
}

/** A Zurich StoreDateTime as UTC epoch ms, read as if it were UTC (NaN when malformed). */
function storeDateTimeAsUtcMs(sdt: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?$/.exec(sdt);
  if (!m) return Number.NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
}

/**
 * The ISO window of the activity timeline: createdAt ± `days`. The Zurich wall clock is read as UTC; the
 * one or two hours this is off are covered by the width of the window. `undefined` when createdAt is malformed.
 */
export function activityWindow(createdAt: string, days = SECURITY_ACTIVITY_WINDOW_DAYS): { from: string; to: string } | undefined {
  const center = storeDateTimeAsUtcMs(createdAt);
  if (Number.isNaN(center)) return undefined;
  return { from: new Date(center - days * DAY_MS).toISOString(), to: new Date(center + days * DAY_MS).toISOString() };
}

/** Case history newest first (ISO `at` sorts as text; the entry id breaks ties). */
export function sortHistoryNewestFirst<T extends Pick<SecurityEventHistoryEntry, 'at'> & { okey?: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => b.at.localeCompare(a.at) || (b.okey ?? '').localeCompare(a.okey ?? ''));
}

/** Activities newest first. */
export function sortActivitiesNewestFirst(activities: readonly SecurityActivityModel[]): SecurityActivityModel[] {
  return [...activities].sort((a, b) => b.at.localeCompare(a.at) || a.okey.localeCompare(b.okey));
}

/**
 * How many activities the detail draws at once. An anonymous event lists everything its IP did; thousands of
 * `ion-item`s block the main thread in WebKit's hit testing, so the app no longer reacts to clicks.
 */
export const SECURITY_ACTIVITY_PAGE_SIZE = 100;

/** The infrastructure changes of deploys, reduced to what the summary line says. */
export interface DeployActivitySummary {
  count: number;
  /** ISO time of the oldest one */
  from: string;
  /** ISO time of the newest one */
  to: string;
}

/** An infrastructure change inside a deploy window: a deploy writes one per function. */
export function isDeployActivity(activity: Pick<SecurityActivityModel, 'type' | 'details'>): boolean {
  return activity.type === 'infraChange' && activity.details?.['window'] === 'deploy';
}

/** Splits activities (newest first) into the rows to list and the summary of the deploy rows (`undefined` without any). */
export function collapseDeployActivities(
  sorted: readonly SecurityActivityModel[]): { rows: SecurityActivityModel[]; deploys: DeployActivitySummary | undefined } {
  const deploys = sorted.filter(isDeployActivity);
  return {
    rows: sorted.filter((a) => !isDeployActivity(a)),
    deploys: deploys.length === 0 ? undefined : { count: deploys.length, from: deploys[deploys.length - 1].at, to: deploys[0].at },
  };
}

/** A StoreDateTime `yyyyMMddHHmmss` as `dd.MM.yyyy HH:mm` (Zurich wall clock, as stored); else the input. */
export function formatStoreDateTime(sdt: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(sdt);
  return m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : sdt;
}

/** An ISO timestamp as local `dd.MM.yyyy HH:mm:ss`; else the input. */
export function formatIsoDateTime(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return iso;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** StoreDate `yyyyMMdd` ↔ the `yyyy-MM-dd` of an `<input type="date">`. */
export function storeDateToInput(storeDate: string): string {
  return /^\d{8}$/.test(storeDate) ? `${storeDate.slice(0, 4)}-${storeDate.slice(4, 6)}-${storeDate.slice(6, 8)}` : '';
}
export function inputToStoreDate(value: string | null | undefined): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? (value as string).replace(/-/g, '') : '';
}

/** The operator actions the detail offers for an event, in ActionSheet order. */
export function availableSecurityActions(
  event: Pick<SecurityEventModel, 'status' | 'uid' | 'legalHold' | 'type' | 'country'>,
  operatorUid: string | undefined,
): SecurityOperatorAction[] {
  const actions: SecurityOperatorAction[] = [];
  // also on the own account: the operator abroad allows it from a session that still runs
  if (event.status === 'open' && event.type === 'blockedSignIn' && event.uid && event.country) actions.push('allowOnce');
  if (event.status === 'open') actions.push('acknowledge');
  if (event.status !== 'falsePositive') actions.push('falsePositive');
  actions.push('note');
  // the callable refuses both for an event without a user and for the operator's own account
  if (event.uid && event.uid !== operatorUid) actions.push('forceLogout', 'disableAccount');
  actions.push(event.legalHold ? 'releaseHold' : 'legalHold');
  return actions;
}

/** Actions that need a confirm dialog before they run. */
export function needsSecurityConfirm(action: SecurityOperatorAction): boolean {
  return action === 'forceLogout' || action === 'disableAccount' || action === 'allowOnce';
}

/** The result text of a failed `handleSecurityEvent` call, by the callable's error code. */
export type SecurityActionResult = 'result_denied' | 'result_own_account' | 'result_no_user' | 'result_not_found' | 'result_partial' | 'result_failed';

export function securityActionErrorKey(error: unknown): SecurityActionResult {
  const code = String((error as { code?: unknown })?.code ?? '').replace(/^functions\//, '');
  const message = String((error as { message?: unknown })?.message ?? '');
  switch (code) {
    case 'permission-denied': return 'result_denied';
    case 'not-found': return 'result_not_found';
    // the callable says «you cannot lock yourself out», «the event names no user» or (still after the step-up) «reauth-required»
    case 'failed-precondition':
      if (message === 'reauth-required') return 'result_failed';
      return /yourself/i.test(message) ? 'result_own_account' : 'result_no_user';
    // the action failed or applied only in part; the case history has an entry
    case 'internal': return 'result_partial';
    default: return 'result_failed';
  }
}
