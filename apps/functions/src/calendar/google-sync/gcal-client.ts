// apps/functions/src/calendar/google-sync/gcal-client.ts
// Thin fetch-based Google Calendar v3 client. The calendar.app.created scope limits it to calendars this app created.
// Code exchange, refresh and revoke come from external-doc/gdrive-client.
// Error messages carry only the HTTP status and Google's reason string: never tokens, ids or event content.

import type { GcalEvent } from './map.logic';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3/calendars';
const TIMEOUT_MS = 30_000;
/** Waits before the first and the second retry of a rate-limited call. */
const BACKOFF_MS = [1_000, 2_000];
const RATE_LIMIT_REASONS = ['rateLimitExceeded', 'userRateLimitExceeded'];

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';

export function buildCalendarAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: `${CALENDAR_SCOPE} openid email`,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  return `${AUTH_URL}?${params}`;
}

/** Google's error reason from a JSON error body, read defensively. Never returns the raw body. */
async function errorReason(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: { errors?: { reason?: unknown }[] } };
    const reason = body.error?.errors?.[0]?.reason;
    return typeof reason === 'string' ? reason : undefined;
  } catch {
    return undefined;
  }
}

type Outcome = { res: Response; reason?: string };

/** One API call; a rate limit (429, or 403 with a rate-limit reason) is retried with backoff. */
async function call(token: string, method: string, url: string, body: unknown, fetchFn: typeof fetch): Promise<Outcome> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchFn(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) return { res };
    const reason = await errorReason(res);
    const limited = res.status === 429 || (res.status === 403 && RATE_LIMIT_REASONS.includes(reason ?? ''));
    if (!limited || attempt >= BACKOFF_MS.length) return { res, reason };
    await new Promise(resolve => setTimeout(resolve, BACKOFF_MS[attempt]));
  }
}

/** A call Google refused; `status` tells a rejected event (400) from everything else. */
export class GcalError extends Error {
  public constructor(message: string, public readonly status: number) {
    super(message);
  }
}

const failure = (what: string, { res, reason }: Outcome): GcalError =>
  new GcalError(`${what} failed: ${res.status}${reason ? ` ${reason}` : ''}`, res.status);

/** Already deleted, or never there. */
const isGone = (res: Response): boolean => res.status === 404 || res.status === 410;

const calendarUrl = (calendarId: string): string => `${CALENDAR_API}/${encodeURIComponent(calendarId)}`;
const eventsUrl = (calendarId: string): string => `${calendarUrl(calendarId)}/events`;
const eventUrl = (calendarId: string, eventId: string): string =>
  `${eventsUrl(calendarId)}/${encodeURIComponent(eventId)}?sendUpdates=none`;

export async function createCalendar(token: string, summary: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const out = await call(token, 'POST', CALENDAR_API, { summary, timeZone: 'Europe/Zurich' }, fetchFn);
  if (!out.res.ok) throw failure('google calendar create', out);
  const { id } = (await out.res.json()) as { id?: string };
  if (!id) throw new Error('google calendar create returned no id');
  return id;
}

/** false = the calendar was deleted. */
export async function getCalendar(token: string, calendarId: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const out = await call(token, 'GET', calendarUrl(calendarId), undefined, fetchFn);
  if (out.res.ok) return true;
  if (isGone(out.res)) return false;
  throw failure('google calendar get', out);
}

export async function deleteCalendar(token: string, calendarId: string, fetchFn: typeof fetch = fetch): Promise<void> {
  const out = await call(token, 'DELETE', calendarUrl(calendarId), undefined, fetchFn);
  if (!out.res.ok && !isGone(out.res)) throw failure('google calendar delete', out);
}

/** 'exists': the id is taken, also by an event deleted earlier. 'noCalendar': the calendar is gone. */
export async function insertEvent(
  token: string,
  calendarId: string,
  ev: GcalEvent,
  fetchFn: typeof fetch = fetch,
): Promise<'ok' | 'exists' | 'noCalendar'> {
  const out = await call(token, 'POST', `${eventsUrl(calendarId)}?sendUpdates=none`, ev, fetchFn);
  if (out.res.ok) return 'ok';
  if (out.res.status === 409) return 'exists';
  if (out.res.status === 404) return 'noCalendar';
  throw failure('google event insert', out);
}

export async function patchEvent(
  token: string,
  calendarId: string,
  ev: GcalEvent,
  fetchFn: typeof fetch = fetch,
): Promise<'ok' | 'gone'> {
  // patch merges nested objects: the unused date/dateTime fields must be nulled, or a change between all-day and timed fails
  const when = (time: GcalEvent['start']) => ({ date: null, dateTime: null, timeZone: null, ...time });
  const body = { ...ev, start: when(ev.start), end: when(ev.end) };
  const out = await call(token, 'PATCH', eventUrl(calendarId, ev.id), body, fetchFn);
  if (out.res.ok) return 'ok';
  if (isGone(out.res)) return 'gone';
  throw failure('google event patch', out);
}

export async function deleteEvent(
  token: string,
  calendarId: string,
  eventId: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  const out = await call(token, 'DELETE', eventUrl(calendarId, eventId), undefined, fetchFn);
  if (!out.res.ok && !isGone(out.res)) throw failure('google event delete', out);
}
