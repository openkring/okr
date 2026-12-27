import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildCalendarAuthorizeUrl,
  CALENDAR_SCOPE,
  createCalendar,
  deleteCalendar,
  getCalendar,
  deleteEvent,
  insertEvent,
  GcalError,
  patchEvent,
} from './gcal-client';
import { GcalEvent } from './map.logic';

const TOKEN = 'SECRET-ACCESS-TOKEN';
const API = 'https://www.googleapis.com/calendar/v3/calendars';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status: number, reason: string) =>
  json({ error: { code: status, errors: [{ reason, message: `echo ${TOKEN}` }] } }, status);
const empty = () => new Response(null, { status: 204 });
/** A fresh Response per call: a body can only be read once. */
const always = (make: () => Response) => vi.fn<typeof fetch>().mockImplementation(async () => make());

const event: GcalEvent = {
  id: 'abc123',
  status: 'confirmed',
  summary: 'Training',
  description: '',
  location: '',
  start: { date: '2026-05-01' },
  end: { date: '2026-05-02' },
  extendedProperties: { private: { kringKey: 'k1' } },
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Runs a call to its end, skipping the backoff waits. */
async function settle<T>(call: Promise<T>): Promise<T> {
  const done = call.then(
    value => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.runAllTimersAsync();
  const result = await done;
  if ('error' in result) throw result.error;
  return result.value;
}

describe('buildCalendarAuthorizeUrl', () => {
  it('requests offline access with consent and only the app-created calendar scope', () => {
    const u = new URL(buildCalendarAuthorizeUrl('cid', 'https://x/cb', 'st.ate'));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(CALENDAR_SCOPE).toBe('https://www.googleapis.com/auth/calendar.app.created');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: 'cid',
      redirect_uri: 'https://x/cb',
      response_type: 'code',
      scope: 'https://www.googleapis.com/auth/calendar.app.created openid email',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'false',
      state: 'st.ate',
    });
  });
});

describe('createCalendar', () => {
  it('creates a calendar and returns its id', async () => {
    const fetchFn = always(() => json({ id: 'cal@group.calendar.google.com' }));
    expect(await createCalendar(TOKEN, 'SCS', fetchFn)).toBe('cal@group.calendar.google.com');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(API);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    expect(JSON.parse(init?.body as string)).toEqual({ summary: 'SCS', timeZone: 'Europe/Zurich' });
  });

  it('throws when Google returns no id', async () => {
    await expect(createCalendar(TOKEN, 'SCS', always(() => json({})))).rejects.toThrow('no id');
  });
});

describe('getCalendar', () => {
  it('reads the calendar by its encoded id', async () => {
    const fetchFn = always(() => json({ id: 'a@group' }));
    expect(await getCalendar(TOKEN, 'a@group', fetchFn)).toBe(true);
    expect(fetchFn.mock.calls[0][0]).toBe(`${API}/a%40group`);
    expect(fetchFn.mock.calls[0][1]?.method).toBe('GET');
  });

  it.each([404, 410])('reports a calendar answering %i as gone', async status => {
    expect(await getCalendar(TOKEN, 'c', always(() => fail(status, 'notFound')))).toBe(false);
  });

  it('throws on other failures', async () => {
    await expect(getCalendar(TOKEN, 'c', always(() => fail(403, 'forbidden')))).rejects.toThrow('403 forbidden');
  });
});

describe('deleteCalendar', () => {
  it('deletes the calendar by its encoded id', async () => {
    const fetchFn = always(empty);
    await deleteCalendar(TOKEN, 'a@group', fetchFn);
    expect(fetchFn.mock.calls[0][0]).toBe(`${API}/a%40group`);
    expect(fetchFn.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it.each([404, 410])('treats %i as done', async status => {
    await expect(deleteCalendar(TOKEN, 'c', always(() => fail(status, 'notFound')))).resolves.toBeUndefined();
  });

  it('throws on other failures', async () => {
    await expect(deleteCalendar(TOKEN, 'c', always(() => fail(403, 'forbidden')))).rejects.toThrow('403 forbidden');
  });
});

describe('insertEvent', () => {
  it('carries the status of a rejected event', async () => {
    const err = await insertEvent(TOKEN, 'c', event, always(() => fail(400, 'invalid'))).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GcalError);
    expect(err).toMatchObject({ status: 400, message: 'google event insert failed: 400 invalid' });
  });

  it('posts the event without sending updates', async () => {
    const fetchFn = always(() => json({ id: event.id }));
    expect(await insertEvent(TOKEN, 'c', event, fetchFn)).toBe('ok');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`${API}/c/events?sendUpdates=none`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual(event);
  });

  it('reports an id that already exists', async () => {
    expect(await insertEvent(TOKEN, 'c', event, always(() => fail(409, 'duplicate')))).toBe('exists');
  });

  it('reports a missing calendar', async () => {
    expect(await insertEvent(TOKEN, 'c', event, always(() => fail(404, 'notFound')))).toBe('noCalendar');
  });
});

describe('patchEvent', () => {
  it('patches the event and clears the other kind of start and end', async () => {
    const fetchFn = always(() => json({ id: event.id }));
    expect(await patchEvent(TOKEN, 'c', event, fetchFn)).toBe('ok');
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`${API}/c/events/abc123?sendUpdates=none`);
    expect(init?.method).toBe('PATCH');
    // patch merges nested objects: without the nulls an all-day event cannot become a timed one or back
    expect(JSON.parse(init?.body as string)).toEqual({
      ...event,
      start: { date: '2026-05-01', dateTime: null, timeZone: null },
      end: { date: '2026-05-02', dateTime: null, timeZone: null },
    });
  });

  it.each([404, 410])('reports %i as gone', async status => {
    expect(await patchEvent(TOKEN, 'c', event, always(() => fail(status, 'deleted')))).toBe('gone');
  });
});

describe('deleteEvent', () => {
  it('deletes without sending updates', async () => {
    const fetchFn = always(empty);
    await deleteEvent(TOKEN, 'c', 'e1', fetchFn);
    expect(fetchFn.mock.calls[0][0]).toBe(`${API}/c/events/e1?sendUpdates=none`);
    expect(fetchFn.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it.each([404, 410])('treats %i as done', async status => {
    await expect(deleteEvent(TOKEN, 'c', 'e1', always(() => fail(status, 'deleted')))).resolves.toBeUndefined();
  });
});

describe('rate limits', () => {
  it.each([
    [429, 'rateLimitExceeded'],
    [403, 'rateLimitExceeded'],
    [403, 'userRateLimitExceeded'],
  ])('retries %i %s twice with backoff, then throws', async (status, reason) => {
    const fetchFn = always(() => fail(status, reason));
    const call = insertEvent(TOKEN, 'c', event, fetchFn).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect((await call as Error).message).toBe(`google event insert failed: ${status} ${reason}`);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('succeeds when a retry goes through', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(fail(429, 'rateLimitExceeded'))
      .mockResolvedValueOnce(json({ id: event.id }));
    expect(await settle(insertEvent(TOKEN, 'c', event, fetchFn))).toBe('ok');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('does not retry other 403 reasons', async () => {
    const fetchFn = always(() => fail(403, 'quotaExceeded'));
    await expect(settle(insertEvent(TOKEN, 'c', event, fetchFn))).rejects.toThrow('403 quotaExceeded');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('error messages', () => {
  it.each([
    ['createCalendar', (f: typeof fetch) => createCalendar(TOKEN, 's', f)],
    ['getCalendar', (f: typeof fetch) => getCalendar(TOKEN, 'c', f)],
    ['deleteCalendar', (f: typeof fetch) => deleteCalendar(TOKEN, 'c', f)],
    ['insertEvent', (f: typeof fetch) => insertEvent(TOKEN, 'c', event, f)],
    ['patchEvent', (f: typeof fetch) => patchEvent(TOKEN, 'c', event, f)],
    ['deleteEvent', (f: typeof fetch) => deleteEvent(TOKEN, 'c', 'e1', f)],
  ])('%s never carries the token or event content', async (_name, call) => {
    const error = await call(always(() => fail(500, 'backendError'))).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error?.message).toContain('500 backendError');
    expect(error?.message).not.toContain(TOKEN);
    expect(error?.message).not.toContain(event.summary);
  });
});
