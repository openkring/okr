import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { PLATFORM_ID } from '@angular/core';
import { concat, defer, firstValueFrom, NEVER, Observable, of, Subject, throwError } from 'rxjs';

import { AUTH, ENV, FIRESTORE } from '@okr/shared-config';
import { DbQuery, OkrModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { setOfflineDocs } from '@okr/shared-util-core';
import { ToastController } from '@ionic/angular';

// Controllable stand-in for the rxfire real-time stream. Each test swaps the
// implementation to emit data or to error like a Firestore Listen stream does
// (e.g. an async PERMISSION_DENIED during token refresh — the SCS-13 crash).
const collectionDataMock = vi.fn<() => Observable<unknown[]>>();
const docDataMock = vi.fn<() => Observable<unknown>>(() => of(undefined));
const fromRefMock = vi.fn<() => Observable<unknown>>();

vi.mock('rxfire/firestore', () => ({
  collectionData: () => collectionDataMock(),
  docData: () => docDataMock(),
  fromRef: () => fromRefMock(),
}));

const getDocFromServerMock = vi.hoisted(() => vi.fn());
const getCountFromServerMock = vi.hoisted(() => vi.fn());

// Whether the document `createModel` is about to write already exists. Drives the transaction
// mock below; `false` (a free id) is the ordinary case, so the existing tests are unaffected.
const docExists = vi.hoisted(() => ({ value: false }));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  getDocs: vi.fn(),
  getCountFromServer: (...args: unknown[]) => getCountFromServerMock(...args),
  getDocFromServer: (...args: unknown[]) => getDocFromServerMock(...args),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  writeBatch: vi.fn(),
  waitForPendingWrites: vi.fn(),
  arrayRemove: vi.fn((...values: unknown[]) => ({ arrayRemove: values })),
  // createModel takes this branch whenever the caller named the document id. `transaction.set` is
  // routed to the same setDoc mock the other tests assert on, so the retry/denial cases keep
  // working through the guarded path exactly as they did through the bare setDoc.
  runTransaction: vi.fn(async (_db: unknown, body: (t: unknown) => Promise<void>) => {
    let pending: unknown;
    await body({
      get: async (ref: unknown) => ({ exists: () => docExists.value, ref }),
      set: (ref: unknown, data: unknown) => { pending = setDocRelay(ref, data); },
    });
    // The real transaction.set is synchronous and the failure surfaces at commit; the tests model
    // a failing write as a REJECTED setDoc, so the promise has to be awaited here or a denial
    // would be silently discarded and the retry tests would see a successful write.
    await pending;
  }),
}));

// `transaction.set` cannot reference the hoisted setDoc mock directly (it is created by the
// factory above), so it goes through this indirection, wired up right after the import.
const setDocRelay = vi.hoisted(() => (ref: unknown, data: unknown) => setDocRelay.impl(ref, data)) as
  ((ref: unknown, data: unknown) => unknown) & { impl: (ref: unknown, data: unknown) => unknown };

// Writes must never reach the real Sentry client from a unit test.
const captureMessageMock = vi.hoisted(() => vi.fn());
vi.mock('@sentry/angular', () => ({ captureMessage: captureMessageMock }));

// App Check attestation is a network round trip; the service awaits it before re-attaching a
// denied listener, so the tests drive it directly. It answers with an AppCheckOutcome — which of
// the five the attestation was decides both the retry and whether the failure is worth a ticket.
const attestAppCheckMock = vi.hoisted(() => vi.fn(async (): Promise<string> => 'refreshed'));
// The cross-tab nudge to the primary tab (firestore-tab-recovery.ts) — a BroadcastChannel post.
const requestRestartMock = vi.hoisted(() => vi.fn());

// Keep the real ENV/FIRESTORE injection tokens (and the real `isAttested`, which is a pure
// projection of the outcome); only force the init guard true.
vi.mock('@okr/shared-config', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return { ...actual, isFirestoreInitializedCheck: () => true, attestAppCheck: attestAppCheckMock,
    requestFirestoreStreamRestartInOtherTabs: requestRestartMock };
});

import { doc, runTransaction, setDoc, updateDoc, writeBatch, waitForPendingWrites } from 'firebase/firestore';

import { FirestoreService } from './firestore.service';

const setDocMock = vi.mocked(setDoc);
const runTransactionMock = vi.mocked(runTransaction);
setDocRelay.impl = (ref, data) => setDocMock(ref as never, data as never);
const updateDocMock = vi.mocked(updateDoc);
const docMock = vi.mocked(doc);

const QUERY: DbQuery[] = [{ key: 'tenants', operator: 'array-contains', value: 'scs' }];

function makeService(currentUser: unknown = { uid: 'u1' }): FirestoreService {
  TestBed.configureTestingModule({
    providers: [
      FirestoreService,
      { provide: PLATFORM_ID, useValue: 'browser' },
      { provide: ENV, useValue: { tenantId: 'scs', services: {} } },
      { provide: FIRESTORE, useValue: {} },
      { provide: AUTH, useValue: { currentUser } },
      { provide: ToastController, useValue: {} },
      { provide: I18nService, useValue: { translateAll: vi.fn(() => ({})) } },
    ],
  });
  return TestBed.inject(FirestoreService);
}

/** A Firestore Listen rejection, as the SDK raises it. */
function permissionDenied(): Error & { code: string } {
  return Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
}

/** A stream that fails the first `failures` subscriptions and then emits `value`. */
function failsThenEmits<T>(failures: number, value: T): Observable<T> {
  let attempt = 0;
  return defer(() => (attempt++ < failures ? throwError(() => permissionDenied()) : of(value)));
}

/** A query snapshot as fromRef emits it. */
function snapshot(ids: string[], fromCache: boolean): unknown {
  return { docs: ids.map(id => ({ id, data: () => ({ name: id }) })), metadata: { fromCache } };
}

// The badge sources (open tasks, open invitations) must tell «no items» from «listener failed» and
// from «cache only» (1.127 final review I2); searchData cannot.
describe('FirestoreService.searchDataWithMeta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('passes the items and the fromCache flag through', async () => {
    fromRefMock.mockReturnValue(of(snapshot(['t1'], true), snapshot(['t1', 't2'], false)));
    const svc = makeService();
    const values: unknown[] = [];
    await new Promise<void>(resolve => svc.searchDataWithMeta('tasks', QUERY, 'dueDate', 'asc').subscribe({
      next: v => values.push(v), complete: resolve,
    }));
    expect(values).toEqual([
      { items: [{ name: 't1', okey: 't1' }], fromCache: true, failed: false },
      { items: [{ name: 't1', okey: 't1' }, { name: 't2', okey: 't2' }], fromCache: false, failed: false },
    ]);
  });

  it('settles a failed listener on failed: true, not on a plain empty result', async () => {
    fromRefMock.mockReturnValue(throwError(() => new Error('boom')));
    const svc = makeService();
    const value = await firstValueFrom(svc.searchDataWithMeta('tasks', QUERY, 'dueDate', 'asc'));
    expect(value).toEqual({ items: [], fromCache: false, failed: true });
  });
});

describe('FirestoreService.searchData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  it('emits the query results on the happy path', async () => {
    collectionDataMock.mockReturnValue(of([{ okey: 's1' }, { okey: 's2' }]));
    const svc = makeService();
    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(rows).toHaveLength(2);
  });

  // Root cause of SCS-13: an async PERMISSION_DENIED from the real-time Listen
  // stream must NOT propagate as an error notification — otherwise the rxResource
  // consuming it flips to error status and `.value()` re-throws inside change
  // detection, crashing the app.
  it('recovers to an empty list when the stream errors asynchronously', async () => {
    collectionDataMock.mockReturnValue(
      throwError(() => new Error('Missing or insufficient permissions.')),
    );
    const svc = makeService();
    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(rows).toEqual([]);
  });

  it('does not cache a failed stream, so a later subscription rebuilds the listener', async () => {
    collectionDataMock.mockReturnValueOnce(
      throwError(() => new Error('Missing or insufficient permissions.')),
    );
    const svc = makeService();
    await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    // second attempt: the transient error is gone, the query must succeed again
    collectionDataMock.mockReturnValue(of([{ okey: 's1' }]));
    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(rows).toHaveLength(1);
  });

  // signOut() revokes the token and the server terminates every still-open rule-gated
  // listener with PERMISSION_DENIED at once. That burst is expected teardown, so it must
  // not be reported as an error — it drowned out genuine failures on every logout.
  it('does not report a permission error raised after sign-out as an error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(throwError(() => permissionDenied()));
    const svc = makeService(null);   // signed out
    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(rows).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  // The counterpart: denied while still signed in is a real rules/query defect
  // (e.g. a query that doesn't constrain the field its rule reads) and must stay loud.
  it('still reports a permission error raised while signed in', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(throwError(() => permissionDenied()));
    const svc = makeService({ uid: 'u1' });
    await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  // A non-permission failure (network, unavailable) is never sign-out teardown,
  // so it stays loud even with nobody signed in.
  it('still reports a non-permission stream error when signed out', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(
      throwError(() => Object.assign(new Error('backend unavailable'), { code: 'unavailable' })),
    );
    const svc = makeService(null);
    await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  // The section picker's websites query needed a composite index that was never deployed
  // (SCS-M4 breadcrumbs): searchData returned [] and only the console knew. Such a defect must
  // reach Sentry — once per call site, however often the listener is rebuilt.
  it('reports a query defect such as a missing index to Sentry, once per call site', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(throwError(() =>
      Object.assign(new Error('The query requires an index. You can create it here: https://…'), { code: 'failed-precondition' })));
    const svc = makeService();

    const rows = await firstValueFrom(svc.searchData('websites', QUERY, 'name', 'asc'));
    await firstValueFrom(svc.searchData('websites', QUERY, 'name', 'asc'));

    expect(rows).toEqual([]);
    expect(captureMessageMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock.mock.calls[0][0]).toBe('FirestoreService.searchData(websites) stream error: failed-precondition');
    expect(captureMessageMock.mock.calls[0][1]).toMatchObject({
      level: 'error',
      tags: { firestoreCode: 'failed-precondition' },
      extra: { context: 'searchData(websites)', detail: expect.stringContaining('requires an index') },
    });
    vi.mocked(console.error).mockRestore();
  });

  // KRING-S/T/V: a failed AsyncQueue hits every listener first; the global recovery handler
  // reports it once and reloads, so the listener must stay quiet.
  it('leaves a failed Firestore queue to the global recovery handler', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(throwError(() => new Error(
      'FIRESTORE (12.16.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815) CONTEXT: {"el":"Attempt to iterate a cursor that doesn\'t exist"}')));
    const svc = makeService();
    const rows = await firstValueFrom(svc.searchData('memberships', QUERY, 'name', 'asc'));
    expect(rows).toEqual([]);
    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('does not send self-healing stream errors to Sentry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(throwError(() => Object.assign(new Error('backend unavailable'), { code: 'unavailable' })));
    const svc = makeService(null);
    await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    collectionDataMock.mockReturnValue(throwError(() => permissionDenied()));
    await firstValueFrom(svc.searchData('persons', QUERY, 'name', 'asc'));

    expect(captureMessageMock).not.toHaveBeenCalled();
    vi.mocked(console.error).mockRestore();
  });

  // A backgrounded tab wakes with an EXPIRED App Check token (Safari suspends the refresh timer),
  // and the backend then kills every open listener at once with PERMISSION_DENIED — while the
  // user is still perfectly signed in. Before the retry, each of those listeners completed as an
  // empty stream and nothing ever re-subscribed: the whole app came back with empty lists and one
  // permission-denied line per collection. Refresh the token and re-attach instead.
  it('re-attaches a listener denied while signed in, after refreshing the App Check token', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(failsThenEmits(1, [{ okey: 's1' }]));
    const svc = makeService({ uid: 'u1' });

    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    expect(rows).toHaveLength(1);
    expect(attestAppCheckMock).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();   // recovered, so nothing to report
    error.mockRestore();
  });

  // 2026-12-02: a new tab's listeners ride on the PRIMARY tab's stream (multi-tab cache), so a
  // token refreshed here cannot heal them — the denied tab must ask the others to restart.
  it('asks the other tabs to restart their streams when a listener is denied', async () => {
    collectionDataMock.mockReturnValue(failsThenEmits(1, [{ okey: 's1' }]));
    const svc = makeService({ uid: 'u1' });

    await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    expect(requestRestartMock).toHaveBeenCalledWith(expect.stringContaining('sessions'));
  });

  // The budget is bounded: a denial that outlives it is not about the token.
  it('gives up after the retry budget and falls back to an empty list', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(failsThenEmits(99, [{ okey: 's1' }]));
    const svc = makeService({ uid: 'u1' });

    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    expect(rows).toEqual([]);
    expect(attestAppCheckMock).toHaveBeenCalledTimes(2);   // DENIAL_RETRIES
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  // The loop that filled the console in bka-app: a permanently denied listener still REPLAYS its
  // cached snapshot on every resubscription, so the previous `resetOnSuccess: true` handed the
  // retry a fresh budget after each emission — emit, deny, retry, emit, forever, one console line
  // per collection per turn. The budget must therefore be time-scoped, not emission-scoped.
  it('stops retrying a listener that emits from cache before every denial', async () => {
    vi.useFakeTimers();
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let subscriptions = 0;
    collectionDataMock.mockReturnValue(
      defer(() => {
        subscriptions++;
        return concat(of([{ okey: 's1' }]), throwError(() => permissionDenied()));
      }),
    );
    const svc = makeService({ uid: 'u1' });

    const sub = svc.searchData('sessions', QUERY, 'startedAt', 'desc').subscribe();
    await vi.advanceTimersByTimeAsync(10_000);   // far beyond the backoff of both retries

    expect(subscriptions).toBe(3);               // initial + DENIAL_RETRIES, then the fast budget is spent
    expect(debug).toHaveBeenCalledTimes(3);      // two fast retries + the scheduled slow re-attempt (15 s)
    expect(error).toHaveBeenCalled();            // the denial finally surfaces instead of looping
    sub.unsubscribe();
    debug.mockRestore();
    error.mockRestore();
    vi.useRealTimers();
  });

  // Sign-out teardown must NOT be retried — the listeners belong to a session that ended, and
  // re-attaching them would fire a second denied round trip per collection on every logout.
  it('does not retry a denial raised after sign-out', async () => {
    collectionDataMock.mockReturnValue(failsThenEmits(1, [{ okey: 's1' }]));
    const svc = makeService(null);   // signed out

    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    expect(rows).toEqual([]);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
  });

  // Transport failures are the SDK's to retry; refreshing an App Check token does nothing for them.
  it('does not retry a non-permission stream error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(
      throwError(() => Object.assign(new Error('backend unavailable'), { code: 'unavailable' })),
    );
    const svc = makeService({ uid: 'u1' });

    await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));

    expect(attestAppCheckMock).not.toHaveBeenCalled();
    error.mockRestore();
  });

  // 2026-10-07: right after a site-data wipe a second app window got EVERY listener denied at
  // once; the two fast retries were spent within two seconds, each stream completed as empty, and
  // nothing ever tried again — the window stayed empty until a manual reload, although the denial
  // had long cleared. The fallback still arrives at once (nothing may hang on it), but the
  // listener re-attaches itself later.
  it('re-attaches a denied listener later, after the fast budget is spent', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    collectionDataMock.mockReturnValue(failsThenEmits(3, [{ okey: 's1' }]));   // initial + 2 fast retries
    const svc = makeService({ uid: 'u1' });

    const emitted: unknown[][] = [];
    const sub = svc.searchData<{ okey: string }>('sessions', QUERY, 'startedAt', 'desc').subscribe(v => emitted.push(v));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(emitted).toEqual([[]]);                   // fallback at once, no spinner left hanging

    await vi.advanceTimersByTimeAsync(15_000);
    expect(emitted).toEqual([[], [{ okey: 's1' }]]);   // the slow re-attempt recovered it

    sub.unsubscribe();
    error.mockRestore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('gives up for good after the slow re-attempts, and a later subscription starts over', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    let subscriptions = 0;
    collectionDataMock.mockReturnValue(defer(() => { subscriptions++; return throwError(() => permissionDenied()); }));
    const svc = makeService({ uid: 'u1' });

    let completed = false;
    const sub = svc.searchData('sessions', QUERY, 'startedAt', 'desc').subscribe({ complete: () => { completed = true; } });
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    // 1 initial + 3 slow re-attempts, each with its own fast budget of 1 + DENIAL_RETRIES.
    expect(subscriptions).toBe(12);
    expect(completed).toBe(true);
    sub.unsubscribe();

    // Evicted on giving up: a later subscription builds a fresh listener.
    collectionDataMock.mockReturnValue(of([{ okey: 's2' }]));
    const rows = await firstValueFrom(svc.searchData('sessions', QUERY, 'startedAt', 'desc'));
    expect(rows).toEqual([{ okey: 's2' }]);

    error.mockRestore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('never re-attaches a listener denied after sign-out', async () => {
    vi.useFakeTimers();
    let subscriptions = 0;
    collectionDataMock.mockReturnValue(defer(() => { subscriptions++; return throwError(() => permissionDenied()); }));
    const svc = makeService(null);   // signed out

    const sub = svc.searchData('sessions', QUERY, 'startedAt', 'desc').subscribe();
    await vi.advanceTimersByTimeAsync(60 * 60_000);

    expect(subscriptions).toBe(1);
    sub.unsubscribe();
    vi.useRealTimers();
  });
});

describe('FirestoreService.refreshCollection', () => {
  /** Live listeners that log when they open and close, and emit a new row per listener. */
  function liveListeners(): string[] {
    const log: string[] = [];
    let n = 0;
    collectionDataMock.mockImplementation(() => new Observable(sub => {
      const id = ++n;
      log.push(`open${id}`);
      sub.next([{ okey: `v${id}` }]);
      return () => log.push(`close${id}`);
    }));
    return log;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    getCountFromServerMock.mockResolvedValue({});
  });

  it('closes the old listener before it opens the new one, and subscribers get the new data', async () => {
    const log = liveListeners();
    const svc = makeService();
    const values: unknown[] = [];
    const sub = svc.searchData('trips', QUERY).subscribe(v => values.push(v));
    expect(await svc.refreshCollection('trips')).toBe(true);
    expect(log).toEqual(['open1', 'close1', 'open2']);
    expect(values).toEqual([[{ okey: 'v1' }], [{ okey: 'v2' }]]);
    sub.unsubscribe();
  });

  it('leaves other collections and unused queries alone', async () => {
    const log = liveListeners();
    const svc = makeService();
    const sub = svc.searchData('persons', QUERY).subscribe();
    svc.searchData('trips', QUERY);
    expect(await svc.refreshCollection('trips')).toBe(false);
    expect(getCountFromServerMock).not.toHaveBeenCalled();
    expect(log).toEqual(['open1']);
    sub.unsubscribe();
  });

  it('keeps the open listener and its data when the server cannot be reached', async () => {
    const log = liveListeners();
    getCountFromServerMock.mockRejectedValue(new Error('unavailable'));
    const svc = makeService();
    const sub = svc.searchData('trips', QUERY).subscribe();
    expect(await svc.refreshCollection('trips')).toBe(false);
    expect(log).toEqual(['open1']);
    sub.unsubscribe();
  });

  it('gives up when the server does not answer in time', async () => {
    vi.useFakeTimers();
    try {
      const log = liveListeners();
      getCountFromServerMock.mockReturnValue(new Promise(() => undefined));
      const svc = makeService();
      const sub = svc.searchData('trips', QUERY).subscribe();
      const result = svc.refreshCollection('trips');
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await result).toBe(false);
      expect(log).toEqual(['open1']);
      sub.unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it('completes the stream when the listener fails for good', async () => {
    collectionDataMock.mockReturnValue(throwError(() => new Error('boom')));
    const svc = makeService();
    const complete = vi.fn();
    svc.searchData('trips', QUERY).subscribe({ complete });
    expect(complete).toHaveBeenCalled();
    expect(await svc.refreshCollection('trips')).toBe(false);
  });
});

describe('FirestoreService.readModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    docDataMock.mockReturnValue(of(undefined));
  });

  it('emits the document on the happy path', async () => {
    docDataMock.mockReturnValue(of({ okey: 'u1' }));
    const svc = makeService();
    const user = await firstValueFrom(svc.readModel('users', 'u1'));
    expect(user).toEqual({ okey: 'u1' });
  });

  // Root cause of SCS-1E: the users/{uid} rule requires signedIn(), so a sign-out or token
  // refresh makes the still-open docData listener fail with PERMISSION_DENIED. That async error
  // must NOT propagate — AppStore.currentUserResource consumes this stream, and an errored
  // resource re-throws ResourceValueError from .value() inside change detection, crashing the app.
  // Emitting undefined instead reads as "no current user" to every downstream guard.
  // Same resume case as searchData, on the doc stream that backs AppStore.currentUserResource.
  // This one matters most: without the retry, the signed-in user's own users/{uid} listener dies
  // on resume, currentUser goes undefined, and every tenant-scoped resource gated on it collapses
  // to an empty list — the app looks logged in and holds no data.
  it('re-attaches a denied doc listener after refreshing the App Check token', async () => {
    docDataMock.mockReturnValue(failsThenEmits(1, { okey: 'u1' }));
    const svc = makeService({ uid: 'u1' });

    const user = await firstValueFrom(svc.readModel('users', 'u1'));

    expect(user).toEqual({ okey: 'u1' });
    expect(attestAppCheckMock).toHaveBeenCalledTimes(1);
  });

  it('recovers to undefined when the stream errors asynchronously', async () => {
    docDataMock.mockReturnValue(
      throwError(() => new Error('Missing or insufficient permissions.')),
    );
    const svc = makeService();
    const user = await firstValueFrom(svc.readModel('users', 'u1'));
    expect(user).toBeUndefined();
  });

  // The stream behind AppStore.currentUserResource: an `undefined` fallback puts the boot on the
  // "could not finish starting" panel, and the later re-attempt must be able to take it off again.
  it('heals the own user doc from undefined once a later re-attempt is allowed', async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    docDataMock.mockReturnValue(failsThenEmits(3, { okey: 'u1' }));
    const svc = makeService({ uid: 'u1' });

    const emitted: unknown[] = [];
    const sub = svc.readModel('users', 'u1').subscribe(v => emitted.push(v));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(emitted).toEqual([undefined, { okey: 'u1' }]);
    sub.unsubscribe();
    error.mockRestore();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
});

describe('FirestoreService.readModel with pages saved on the device', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });
  afterEach(() => setOfflineDocs(new Map()));

  const snap = (data: unknown, fromCache: boolean) => ({ id: 'p1', exists: () => data !== undefined, data: () => data, metadata: { fromCache } });

  it('shows the saved copy while only the cache answers, and drops it when the server says the page is gone', () => {
    setOfflineDocs(new Map([['pages/p1', { name: 'saved' }]]));
    const live = new Subject<unknown>();
    fromRefMock.mockReturnValue(live);
    const seen: unknown[] = [];
    const sub = makeService().readModel('pages', 'p1').subscribe(v => seen.push(v));
    live.next(snap(undefined, true));
    live.next(snap({ name: 'live' }, false));
    live.next(snap(undefined, false));
    sub.unsubscribe();
    expect(seen).toEqual([{ name: 'saved', okey: 'p1' }, { name: 'live', okey: 'p1' }, undefined]);
  });

  it('takes a copy that is loaded after the read has started', () => {
    fromRefMock.mockReturnValue(concat(of(snap(undefined, true)), NEVER));
    const seen: unknown[] = [];
    const sub = makeService().readModel('sections', 'p1').subscribe(v => seen.push(v));
    setOfflineDocs(new Map([['sections/p1', { name: 'saved' }]]));
    sub.unsubscribe();
    expect(seen).toEqual([undefined, { name: 'saved', okey: 'p1' }]);
  });

  it('leaves other collections alone', async () => {
    setOfflineDocs(new Map([['calevents/p1', { name: 'saved' }]]));
    docDataMock.mockReturnValue(of(undefined));
    await expect(firstValueFrom(makeService().readModel('calevents', 'p1'))).resolves.toBeUndefined();
    expect(fromRefMock).not.toHaveBeenCalled();
  });
});

describe('FirestoreService.readTenantModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
  });

  const read = (doc: unknown, includeArchived = false) => {
    TestBed.resetTestingModule();   // a fresh service per read: its doc cache would replay the first one
    docDataMock.mockReturnValue(of(doc));
    return firstValueFrom(makeService().readTenantModel('calevents', 'e1', 'scs', includeArchived));
  };

  it('emits a document of the tenant or of the system sentinel', async () => {
    await expect(read({ okey: 'e1', tenants: ['scs'], isArchived: false })).resolves.toEqual({ okey: 'e1', tenants: ['scs'], isArchived: false });
    await expect(read({ okey: 'e1', tenants: ['system'], isArchived: false })).resolves.toEqual({ okey: 'e1', tenants: ['system'], isArchived: false });
  });

  it('hides a document of another tenant, an archived one and a missing one', async () => {
    await expect(read({ okey: 'e1', tenants: ['kring'], isArchived: false })).resolves.toBeUndefined();
    await expect(read({ okey: 'e1', tenants: ['scs'], isArchived: true })).resolves.toBeUndefined();
    await expect(read(undefined)).resolves.toBeUndefined();
  });

  it('keeps an archived document when asked to', async () => {
    await expect(read({ okey: 'e1', tenants: ['scs'], isArchived: true }, true)).resolves.toEqual({ okey: 'e1', tenants: ['scs'], isArchived: true });
  });

  it('emits undefined for an empty key without opening a listener', async () => {
    const svc = makeService();
    await expect(firstValueFrom(svc.readTenantModel('calevents', '', 'scs'))).resolves.toBeUndefined();
    expect(docDataMock).not.toHaveBeenCalled();
  });
});

describe('FirestoreService.createModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    attestAppCheckMock.mockResolvedValue('refreshed');
    docExists.value = false;                          // the id is free unless a test says otherwise
    docMock.mockReturnValue({ id: 'a1' } as never);   // createModel returns ref.id
  });

  // The regression this guard exists for: on 2026-08-23 a hand-minted person id was recycled and
  // `persons/p_schaller_darinka` silently became a copy of somebody else's record — an
  // unconditional setDoc replaced the document whole, and reset its `tenants` on the way out.
  it('refuses to overwrite a document when the caller named an id that is taken', async () => {
    docExists.value = true;
    setDocMock.mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.createModel('persons', { okey: 'p_schaller_darinka', tenants: ['bka'] } as never,
      undefined, undefined, undefined, true);

    expect(key).toBeUndefined();
    expect(setDocMock).not.toHaveBeenCalled();
    expect(captureMessageMock).toHaveBeenCalledWith(
      expect.stringContaining('persons/p_schaller_darinka'),
      expect.objectContaining({ tags: expect.objectContaining({ firestoreCode: 'already-exists' }) }));
  });

  // Content-addressed and deterministic-by-design ids (a document keyed by file hash, a diary
  // entry keyed by author+date) still have to be able to replace what is there.
  it('overwrites a taken id when allowOverwrite is set', async () => {
    docExists.value = true;
    setDocMock.mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.createModel('diaries', { okey: 'bka_u1_20260910', tenants: ['bka'] } as never,
      undefined, undefined, undefined, true, true);

    expect(key).toBeDefined();
    expect(setDocMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock).not.toHaveBeenCalled();
  });

  // No okey means a generated id, where a collision cannot happen — that path must not pay for a
  // transaction, and it is by far the common one.
  it('writes straight through without a transaction when no okey is supplied', async () => {
    docExists.value = true;   // would refuse if the guard ran, proving it does not
    setDocMock.mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.createModel('activities', { okey: '', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(key).toBeDefined();
    expect(runTransactionMock).not.toHaveBeenCalled();
    expect(setDocMock).toHaveBeenCalledTimes(1);
  });

  it('returns the document id on the happy path', async () => {
    setDocMock.mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(key).toBeDefined();
    expect(setDocMock).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
  });

  // Root cause of SCS-8N: App Check is ENFORCED on Firestore, and a cached token the backend no
  // longer accepts passes the caller's `ensureAppCheckToken()` pre-flight untouched (it returns
  // immediately while a token is cached). The write was then denied outright — the `auth/login`
  // activity written on the login page was lost and only a Sentry warning remained. A forced
  // attestation plus one retry recovers it, exactly as recoverFromTokenDenial does for reads.
  it('retries a denied write once after forcing a fresh App Check token', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    setDocMock.mockRejectedValueOnce(permissionDenied()).mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(key).toBeDefined();
    expect(setDocMock).toHaveBeenCalledTimes(2);
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);   // forced, not the cache
    expect(captureMessageMock).not.toHaveBeenCalled();                       // recovered, so no ticket
    debug.mockRestore();
  });

  // A denial that survives a freshly minted token is not about the token — report it once and stop.
  it('reports to Sentry when the retry is denied as well', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(permissionDenied());
    const svc = makeService();

    const key = await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(key).toBeUndefined();
    expect(setDocMock).toHaveBeenCalledTimes(2);          // one retry, never a loop
    expect(captureMessageMock).toHaveBeenCalledTimes(1);
    debug.mockRestore();
    error.mockRestore();
  });

  // The Sentry report is the ONLY trace a suppressed write leaves, so it has to say WHICH of the
  // two causes a permission-denied write had. SCS-8M sat unclassifiable for want of this tag: its
  // rules were verified (emulator) to ALLOW the payload, so the denial was attestation — but
  // nothing in the ticket could distinguish that from a rules defect.
  it('tags a surviving denial as `refreshed` when attestation succeeded', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(permissionDenied());
    attestAppCheckMock.mockResolvedValue('refreshed');
    const svc = makeService();

    await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(captureMessageMock.mock.calls[0][1].tags).toMatchObject({
      firestoreCode: 'permission-denied', appCheck: 'refreshed',
    });
    debug.mockRestore();
    error.mockRestore();
  });

  // A denial that survives an attestation which produced NO token is App Check enforcement on a
  // tab that woke without network — the browser's doing, not a bug of ours, and every caller on
  // this path is best-effort. It stays in the console and out of Sentry (SCS-8M was ignored after
  // 32 such events; SCS-9W reported exactly this outcome and was triaged as a rules defect).
  it('does not report a denial when attestation produced no token', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(permissionDenied());
    attestAppCheckMock.mockResolvedValue('unavailable');
    const svc = makeService();

    await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();     // and the log says so, instead of claiming a refresh
    expect(debug).toHaveBeenCalled();    // …including the fact that it was not reported
    warn.mockRestore();
    debug.mockRestore();
    error.mockRestore();
  });

  // The cooldown answers from ANOTHER caller's refresh, so this write attested nothing — it is not
  // evidence that a fresh token was rejected, and must not open a ticket claiming it was (KWA-4).
  it('does not report a denial that only reached the attestation cooldown', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(permissionDenied());
    attestAppCheckMock.mockResolvedValue('cooldown');
    const svc = makeService();

    await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(captureMessageMock).not.toHaveBeenCalled();
    debug.mockRestore();
    error.mockRestore();
  });

  // The one App-Check-shaped denial that IS ours: no registerAppCheck() in that app's main.ts
  // denies every single write, and bka-app shipped exactly that. It must never be silenced.
  it('reports a denial when App Check was never registered', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(permissionDenied());
    attestAppCheckMock.mockResolvedValue('unregistered');
    const svc = makeService();

    await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(captureMessageMock.mock.calls[0][1].tags).toMatchObject({ appCheck: 'unregistered' });
    warn.mockRestore();
    error.mockRestore();
  });

  // Sentry fingerprints a captureMessage by its text, so a document id in the title opened a NEW
  // issue per document — three `createModel(sessions/…)` tickets in 20 days. The id belongs in
  // `extra`, where it is still there to look up.
  it('groups the report by call site, keeping the document id in extra', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(permissionDenied());
    attestAppCheckMock.mockResolvedValue('refreshed');
    const svc = makeService();

    // the doc() stub fixes the id, so the id under test is the one the report carries
    await svc.createModel('sessions', { okey: 'gh1rp9ew6jjnkf60s0cn', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);
    const reportedId = (docMock.mock.results[0].value as { id: string }).id;

    expect(captureMessageMock.mock.calls[0][0])
      .toBe('FirestoreService.createModel(sessions/…) failed silently: permission-denied');
    expect(captureMessageMock.mock.calls[0][1].extra)
      .toMatchObject({ context: `createModel(sessions/${reportedId})` });
    debug.mockRestore();
    error.mockRestore();
  });

  // Transport failures are the SDK's to retry; a fresh App Check token does nothing for them.
  it('does not retry a non-permission write failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    setDocMock.mockRejectedValue(Object.assign(new Error('backend unavailable'), { code: 'unavailable' }));
    const svc = makeService();

    await svc.createModel('activities', { okey: 'a1', tenants: ['scs'] } as never,
      undefined, undefined, undefined, true);

    expect(setDocMock).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// SCS-9W: `updateModel` was the half of the write path that never got the SCS-8N recovery. A Safari
// tab suspended for ~22 h woke holding a cached App Check token the backend no longer accepted, and
// the session heartbeat was denied outright — one silent Sentry warning and a session that stayed
// open until the server-side orphan cleanup closed it.
// A poll is written by batch or transaction, outside createModel. On iOS/iPadOS such a write hit an
// expired App Check token after the app came back from the background, and failed for good.
describe('FirestoreService.commitBatch', () => {
  const writeBatchMock = vi.mocked(writeBatch);

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  it('commits what build added', async () => {
    const batch = { commit: vi.fn().mockResolvedValue(undefined) };
    writeBatchMock.mockReturnValue(batch as never);
    const build = vi.fn();

    await makeService().commitBatch('test', build);

    expect(build).toHaveBeenCalledWith(batch);
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
  });

  // A WriteBatch throws on a second commit(), so a retry on the same batch could never succeed.
  it('retries a denied commit on a fresh batch after forcing a new token', async () => {
    const denied = { commit: vi.fn().mockRejectedValue(permissionDenied()) };
    const fresh = { commit: vi.fn().mockResolvedValue(undefined) };
    writeBatchMock.mockReturnValueOnce(denied as never).mockReturnValueOnce(fresh as never);
    const build = vi.fn();

    await makeService().commitBatch('test', build);

    expect(build).toHaveBeenCalledTimes(2);
    expect(build).toHaveBeenLastCalledWith(fresh);
    expect(fresh.commit).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);
  });

  it('gives up after one retry', async () => {
    const batch = { commit: vi.fn().mockRejectedValue(permissionDenied()) };
    writeBatchMock.mockReturnValue(batch as never);

    await expect(makeService().commitBatch('test', vi.fn())).rejects.toMatchObject({ code: 'permission-denied' });
    expect(batch.commit).toHaveBeenCalledTimes(2);
  });

  it('does not retry another failure', async () => {
    const batch = { commit: vi.fn().mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' })) };
    writeBatchMock.mockReturnValue(batch as never);

    await expect(makeService().commitBatch('test', vi.fn())).rejects.toMatchObject({ code: 'unavailable' });
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
  });
});

// KRING-1P: a callable read an address the client had saved but not yet sent.
describe('FirestoreService.waitForWrites', () => {
  const pendingMock = vi.mocked(waitForPendingWrites);

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it('is true once the server has answered', async () => {
    pendingMock.mockResolvedValue(undefined);
    await expect(makeService().waitForWrites()).resolves.toBe(true);
  });

  it('is false when the writes are still pending after the timeout', async () => {
    vi.useFakeTimers();
    pendingMock.mockReturnValue(new Promise<void>(() => undefined));
    const result = makeService().waitForWrites(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBe(false);
  });

  it('is false instead of rejecting when the wait is cancelled', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    pendingMock.mockRejectedValue(new Error('cancelled'));
    await expect(makeService().waitForWrites()).resolves.toBe(false);
  });
});

describe('FirestoreService.runTransactionWithRetry', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  it('runs the transaction again after a denial', async () => {
    runTransactionMock.mockRejectedValueOnce(permissionDenied());
    const update = vi.fn().mockResolvedValue(undefined);

    await makeService().runTransactionWithRetry('test', update);

    expect(runTransactionMock).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(1);   // the denied attempt never reached the callback
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);
  });
});

describe('FirestoreService.updateModel', () => {
  const MODEL = { okey: 'a1', tenants: ['scs'] };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    attestAppCheckMock.mockResolvedValue('refreshed');
    docMock.mockReturnValue({ id: 'a1' } as never);
  });

  it('returns the key on the happy path without touching App Check', async () => {
    updateDocMock.mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.updateModel('sessions', { ...MODEL } as never,
      false, undefined, undefined, undefined, true);

    expect(key).toBe('a1');
    expect(updateDocMock).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
  });

  it('retries a denied update once after forcing a fresh App Check token', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    updateDocMock.mockRejectedValueOnce(permissionDenied()).mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.updateModel('sessions', { ...MODEL } as never,
      false, undefined, undefined, undefined, true);

    expect(key).toBe('a1');
    expect(updateDocMock).toHaveBeenCalledTimes(2);
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);   // forced, not the cache
    expect(captureMessageMock).not.toHaveBeenCalled();                       // recovered, so no ticket
    debug.mockRestore();
  });

  // forceOverwrite takes the setDoc branch; the retry has to re-run that same branch.
  it('retries the overwrite branch too', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    setDocMock.mockRejectedValueOnce(permissionDenied()).mockResolvedValue(undefined);
    const svc = makeService();

    const key = await svc.updateModel('sessions', { ...MODEL } as never,
      true, undefined, undefined, undefined, true);

    expect(key).toBe('a1');
    expect(setDocMock).toHaveBeenCalledTimes(2);
    expect(updateDocMock).not.toHaveBeenCalled();
    debug.mockRestore();
  });

  it('reports to Sentry when the retry is denied as well', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    updateDocMock.mockRejectedValue(permissionDenied());
    const svc = makeService();

    const key = await svc.updateModel('sessions', { ...MODEL } as never,
      false, undefined, undefined, undefined, true);

    expect(key).toBeUndefined();
    expect(updateDocMock).toHaveBeenCalledTimes(2);          // one retry, never a loop
    expect(captureMessageMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock.mock.calls[0][1].tags).toMatchObject({
      firestoreCode: 'permission-denied', appCheck: 'refreshed',
    });
    debug.mockRestore();
    error.mockRestore();
  });

  it('does not retry a non-permission update failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    updateDocMock.mockRejectedValue(Object.assign(new Error('backend unavailable'), { code: 'unavailable' }));
    const svc = makeService();

    await svc.updateModel('sessions', { ...MODEL } as never,
      false, undefined, undefined, undefined, true);

    expect(updateDocMock).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// Spec 1.101 phase 5: the AOC reindex writes through `updateObjectStrict` (silent, rejecting, so the
// caller can report ONE summary). It must recover from a stale App Check token like the other writes.
describe('FirestoreService.updateObjectStrict', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    attestAppCheckMock.mockResolvedValue('refreshed');
    docMock.mockReturnValue({ id: 'a1' } as never);
  });

  it('retries a denied update once after forcing a fresh App Check token', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    updateDocMock.mockRejectedValueOnce(permissionDenied()).mockResolvedValue(undefined);
    const svc = makeService();

    await expect(svc.updateObjectStrict('persons', 'a1', { index: 'x' })).resolves.toBeUndefined();

    expect(updateDocMock).toHaveBeenCalledTimes(2);
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);
    debug.mockRestore();
  });

  it('still rejects when the retry is denied as well', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    updateDocMock.mockRejectedValue(permissionDenied());
    const svc = makeService();

    await expect(svc.updateObjectStrict('persons', 'a1', { index: 'x' })).rejects.toMatchObject({ code: 'permission-denied' });

    expect(updateDocMock).toHaveBeenCalledTimes(2);          // one retry, never a loop
    debug.mockRestore();
  });

  it('does not retry a non-permission failure and rejects with it', async () => {
    updateDocMock.mockRejectedValue(Object.assign(new Error('backend unavailable'), { code: 'unavailable' }));
    const svc = makeService();

    await expect(svc.updateObjectStrict('persons', 'a1', { index: 'x' })).rejects.toMatchObject({ code: 'unavailable' });

    expect(updateDocMock).toHaveBeenCalledTimes(1);
    expect(attestAppCheckMock).not.toHaveBeenCalled();
  });
});


// Spec 1.132: attendance entries are written by field path, in ONE updateDoc, never as a whole map.
describe('FirestoreService.updateFieldPaths', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    attestAppCheckMock.mockResolvedValue('refreshed');
    docMock.mockReturnValue({ id: 'e1' } as never);
    updateDocMock.mockResolvedValue(undefined);
  });

  it('passes every [path, value] pair to ONE updateDoc call', async () => {
    const svc = makeService();
    const p1 = { segments: ['attendance', 'p1'] };
    await expect(svc.updateFieldPaths('calevents', 'e1', [[p1 as never, { presence: 'present' }], ['attendanceConfirmedAt', '20260901190000']])).resolves.toBe('e1');
    expect(updateDocMock).toHaveBeenCalledTimes(1);
    expect(updateDocMock.mock.calls[0].slice(1)).toEqual([p1, { presence: 'present' }, 'attendanceConfirmedAt', '20260901190000']);
  });

  it('refuses an empty field list without writing', async () => {
    const svc = makeService();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await svc.updateFieldPaths('calevents', 'e1', []);
    expect(updateDocMock).not.toHaveBeenCalled();
  });
});

// Spec 1.132: the finance sub-document is unreadable for most users; a denial must be a quiet `undefined`.
describe('FirestoreService.readObjectQuiet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    attestAppCheckMock.mockResolvedValue('refreshed');
    docMock.mockReturnValue({ id: 'settings' } as never);
  });

  it('emits the document data', async () => {
    docDataMock.mockReturnValue(of({ defaultRate: 1 }));
    const svc = makeService();
    expect(await firstValueFrom(svc.readObjectQuiet('courses/c1/finance/settings'))).toEqual({ defaultRate: 1 });
  });

  it('turns a permission denial into undefined: no throw, no error log, no slow re-attach', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    docDataMock.mockReturnValue(throwError(() => permissionDenied()));
    const svc = makeService();
    expect(await firstValueFrom(svc.readObjectQuiet('courses/c1/finance/settings'))).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    debug.mockRestore();
    error.mockRestore();
  });

  it('survives a stale App Check token: re-attests, then reads', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    docDataMock.mockReturnValue(failsThenEmits(1, { defaultRate: 2 }));
    const svc = makeService();
    expect(await firstValueFrom(svc.readObjectQuiet('courses/c1/finance/settings'))).toEqual({ defaultRate: 2 });
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);
    debug.mockRestore();
  });
});

// Spec 1.132 (fix round 1): the strict read tells «confirmed missing» from «could not be read» — the caller writes
// the result back over the whole document.
describe('FirestoreService.readObjectStrict', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    docMock.mockReturnValue({ id: 'settings' } as never);
  });

  it('returns the document data', async () => {
    getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => ({ defaultRate: 1 }) });
    expect(await makeService().readObjectStrict('courses/c1/finance/settings')).toEqual({ defaultRate: 1 });
  });

  it('returns null when the server confirms that the document does not exist', async () => {
    getDocFromServerMock.mockResolvedValue({ exists: () => false, data: () => undefined });
    expect(await makeService().readObjectStrict('courses/c1/finance/settings')).toBeNull();
  });

  it('rejects when the server cannot be reached or denies, so «unknown» never looks like «missing»', async () => {
    const svc = makeService();
    getDocFromServerMock.mockRejectedValue(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
    await expect(svc.readObjectStrict('courses/c1/finance/settings')).rejects.toThrow('offline');
    getDocFromServerMock.mockRejectedValue(permissionDenied());
    await expect(svc.readObjectStrict('courses/c1/finance/settings')).rejects.toBeDefined();
  });
});

// Spec 1.175: read, compare and write in one transaction, and say truly whether it was written.
describe('FirestoreService.writeChecked', () => {
  type Doc = { okey: string; tenants: string[]; isArchived: boolean; title?: string };
  const MESSAGES = { createConfirm: 'created', createError: 'not created', updateConfirm: 'updated', updateError: 'not updated' };
  const MODEL: Doc = { okey: 'a1', tenants: ['scs'], isArchived: false, title: 'new' };
  const STORED = { tenants: ['scs'], isArchived: false, title: 'new' };
  const isSame = (sent: Doc, stored: Doc) => sent.title === stored.title;
  const update = async () => ({ kind: 'update' as const, key: 'a1', model: { ...MODEL } });
  const create = async () => ({ kind: 'create' as const, key: 'a1', model: { ...MODEL } });
  const user = { okey: 'u1', firstName: 'A', lastName: 'B' } as never;

  const error = (code: string) => Object.assign(new Error(code), { code });
  const get = vi.fn();
  const set = vi.fn();
  const transactionUpdate = vi.fn();
  const toast = vi.fn();
  /** What the commits answer, in turn; undefined = committed. A read that fails ends its attempt. */
  let commits: unknown[];
  let service: FirestoreService;
  const getIdToken = vi.fn();
  const authError = (code: string) => Object.assign(new Error(code), { code, name: 'FirebaseError' });
  /** A save that hangs must fail the test, not time it out. */
  const within = <R>(result: Promise<R>) => Promise.race([result, new Promise<string>(resolve => setTimeout(() => resolve('hangs'), 200))]);

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    commits = [];
    get.mockReset().mockResolvedValue({ exists: () => false });
    toast.mockReset().mockResolvedValue({ present: vi.fn() });
    setDocMock.mockReset().mockResolvedValue(undefined);
    getDocFromServerMock.mockReset();
    attestAppCheckMock.mockResolvedValue('refreshed');
    docMock.mockImplementation(((_db: unknown, path: string) => ({ path })) as never);
    runTransactionMock.mockImplementation((async (_db: unknown, body: (t: unknown) => Promise<void>) => {
      // as the SDK: an attempt whose commit answer is retryable runs again
      for (let attempt = 1; ; attempt++) {
        try {
          await body({ get, set, update: transactionUpdate });
          const answer = commits.shift();
          if (answer) throw answer;
          return;
        } catch (ex) {
          // the SDK itself fails on a code it does not know, and the transaction never settles
          if ((ex as Error).name === 'FirebaseError' && ((ex as { code?: string }).code ?? '').startsWith('auth/')) return new Promise(() => undefined);
          if (attempt >= 5 || !['unavailable', 'aborted'].includes((ex as { code?: string }).code ?? '')) throw ex;
        }
      }
    }) as never);
    getIdToken.mockReset().mockResolvedValue('token');
    service = makeService({ uid: 'u1', getIdToken });
    Object.assign(TestBed.inject(ToastController), { create: toast });
    Object.assign(service['i18n'], { comment_initial_conf: () => 'created', comment_update_conf: () => 'updated' });
    for (const level of ['debug', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  });

  const settled = () => new Promise(resolve => setTimeout(resolve));

  it('updates: merges without okey and undefined values, toast and comment', async () => {
    const result = await service.writeChecked<Doc, string>('sections', async () => ({ kind: 'update', key: 'a1', model: { ...MODEL, title: undefined } }), isSame, MESSAGES, user);
    await settled();
    expect(result).toEqual({ status: 'written', key: 'a1', kind: 'update', sent: { tenants: ['scs'], isArchived: false } });
    expect(transactionUpdate.mock.calls).toEqual([[{ path: 'sections/a1' }, { tenants: ['scs'], isArchived: false }]]);
    expect(set).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'updated' }));
    expect(setDocMock).toHaveBeenCalledTimes(1);   // the comment
    expect(setDocMock.mock.calls[0][1]).toMatchObject({ parentKey: 'sections.a1' });
    expect(updateDocMock).not.toHaveBeenCalled();
    expect(writeBatch).not.toHaveBeenCalled();
  });

  it('creates with the tenant of the app', async () => {
    const result = await service.writeChecked<Doc, string>('sections', async () => ({ kind: 'create', key: 'a1', model: { ...MODEL, tenants: [] } }), isSame, MESSAGES);
    await settled();
    expect(result).toMatchObject({ status: 'written', key: 'a1', kind: 'create' });
    expect(set.mock.calls).toEqual([[{ path: 'sections/a1' }, STORED]]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'created' }));
    expect(setDocMock).not.toHaveBeenCalled();     // no user, no comment
  });

  it('refuses to create over an existing document', async () => {
    get.mockResolvedValue({ exists: () => true, data: () => ({ ...STORED, title: 'other' }) });
    await expect(service.writeChecked<Doc, string>('sections', create, isSame, MESSAGES)).resolves.toEqual({ status: 'failed' });
    expect(set).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'not created' }));
    expect(captureMessageMock).toHaveBeenCalledTimes(1);
  });

  it.each([[['scs', 'p13'], true], [['system', 'scs'], true], [['system'], false], [['p13'], false], ['scs', false], [undefined, false]])(
    'forks: replaces the copy, and detaches a tenant that the original lists (%j: %s), no toast and no comment', async (tenants, detaches) => {
      get.mockResolvedValue({ exists: () => true, data: () => ({ ...STORED, tenants }) });
      const result = await service.writeChecked<Doc, string>('sections', async () => ({ kind: 'fork', key: 'a1_scs', model: { ...MODEL, tenants: ['scs', 'p13'] }, original: 'a1' }), isSame, MESSAGES, user);
      await settled();
      expect(result).toMatchObject({ status: 'written', key: 'a1_scs', kind: 'fork' });
      expect(set.mock.calls).toEqual([[{ path: 'sections/a1_scs' }, STORED]]);
      expect(transactionUpdate.mock.calls).toEqual(detaches ? [[{ path: 'sections/a1' }, { tenants: { arrayRemove: ['scs'] } }]] : []);
      expect(toast).not.toHaveBeenCalled();
      expect(setDocMock).not.toHaveBeenCalled();
    });

  it('reads the original of a fork before it writes, once', async () => {
    get.mockResolvedValue({ exists: () => true, data: () => STORED });
    set.mockImplementationOnce(() => { expect(get).toHaveBeenCalledTimes(1); });
    await service.writeChecked<Doc, string>('sections', async (read) => { await read('a1'); return { kind: 'fork', key: 'a1_scs', model: MODEL, original: 'a1' }; }, isSame, MESSAGES);
    expect(get).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('reads each document once per attempt, as stored', async () => {
    get.mockResolvedValue({ exists: () => true, data: () => STORED });
    const seen: unknown[] = [];
    await service.writeChecked<Doc, string>('sections', async (read) => {
      seen.push(await read('a1'), await read('a1'));
      return update();
    }, isSame, MESSAGES);
    expect(seen).toEqual([STORED, STORED]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('returns a refusal without writing or a toast', async () => {
    await expect(service.writeChecked<Doc, string>('sections', async () => ({ kind: 'refuse', reason: 'conflict' }), isSame, MESSAGES))
      .resolves.toEqual({ status: 'refused', reason: 'conflict' });
    expect(commits).toEqual([]);
    expect(toast).not.toHaveBeenCalled();
    expect(getDocFromServerMock).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', async () => ({ kind: 'fail' as const, message: 'no' })],
    ['throws', async () => { throw new Error('boom'); }],
    ['wants data that cannot be cloned', async () => ({ kind: 'update' as const, key: 'a1', model: { ...MODEL, f: () => 1 } as Doc })],
    ['wants no tenant', async () => ({ kind: 'update' as const, key: 'a1', model: { ...MODEL, tenants: [] } })],
  ])('is failed when the callback %s', async (_label, decide) => {
    await expect(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES)).resolves.toEqual({ status: 'failed' });
    expect(set).not.toHaveBeenCalled();
    expect(transactionUpdate).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'not updated' }));
  });

  it.each(['unavailable', 'permission-denied', 'internal'])('is offline when the read fails with %s', async (code) => {
    get.mockImplementation(async () => { throw error(code); });
    await expect(service.writeChecked<Doc, string>('sections', async (read) => { await read('a1'); return update(); }, isSame, MESSAGES)).resolves.toEqual({ status: 'offline' });
    expect(toast).not.toHaveBeenCalled();
    expect(getDocFromServerMock).not.toHaveBeenCalled();
  });

  it('retries a denied commit once with a fresh App Check token', async () => {
    commits = [error('permission-denied')];
    await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toMatchObject({ status: 'written' });
    expect(attestAppCheckMock).toHaveBeenCalledWith(undefined, true);
  });

  it('is failed after a denied commit, and unreadable does not make it offline', async () => {
    commits = [error('permission-denied'), error('permission-denied')];
    getDocFromServerMock.mockRejectedValue(error('permission-denied'));
    await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toMatchObject({ status: 'failed' });
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'not updated' }));
  });

  it('does not read again after an invalid commit', async () => {
    commits = [error('invalid-argument')];
    await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toEqual({ status: 'failed' });
    expect(getDocFromServerMock).not.toHaveBeenCalled();
  });

  describe('an unclear commit', () => {
    beforeEach(() => { commits = Array.from({ length: 5 }, () => error('unavailable')); });

    it('is written when the document holds what was sent', async () => {
      getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => STORED });
      await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES, user)).resolves.toMatchObject({ status: 'written', key: 'a1', kind: 'update' });
      await settled();
      expect(getDocFromServerMock).toHaveBeenCalledTimes(1);
      expect(getDocFromServerMock).toHaveBeenCalledWith({ path: 'sections/a1' });
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'updated' }));
      expect(setDocMock).toHaveBeenCalledTimes(1);
    });

    it.each([[{ ...STORED, title: 'other' }], [null]])('is failed when the server holds %j', async (stored) => {
      getDocFromServerMock.mockResolvedValue({ exists: () => stored !== null, data: () => stored });
      await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toEqual({ status: 'failed', sent: STORED });
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'not updated' }));
    });

    it('is offline when the server cannot be read, and says what was sent', async () => {
      getDocFromServerMock.mockRejectedValue(error('unavailable'));
      await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toEqual({ status: 'offline', sent: STORED });
      expect(toast).not.toHaveBeenCalled();
    });

    it('is offline when the retry could not read', async () => {
      commits = [error('unavailable')];
      get.mockResolvedValueOnce({ exists: () => true, data: () => STORED }).mockImplementation(async () => { throw error('unavailable'); });
      getDocFromServerMock.mockRejectedValue(error('unavailable'));
      await expect(service.writeChecked<Doc, string>('sections', async (read) => { await read('a1'); return update(); }, isSame, MESSAGES))
        .resolves.toEqual({ status: 'offline', sent: STORED });
    });

    it('is read again when an earlier commit may have been applied before one was denied', async () => {
      commits = [error('unavailable'), error('invalid-argument')];
      getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => STORED });
      await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toMatchObject({ status: 'written' });
    });

    it('is read again when the retry was denied the read', async () => {
      commits = [error('unavailable')];
      get.mockResolvedValueOnce({ exists: () => true, data: () => STORED }).mockImplementation(async () => { throw error('permission-denied'); });
      getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => STORED });
      await expect(service.writeChecked<Doc, string>('sections', async (read) => { await read('a1'); return update(); }, isSame, MESSAGES))
        .resolves.toMatchObject({ status: 'written' });
    });

    it('is offline when the retried create finds a document that cannot be read again', async () => {
      commits = [error('unavailable')];
      get.mockResolvedValueOnce({ exists: () => false }).mockResolvedValue({ exists: () => true, data: () => STORED });
      getDocFromServerMock.mockRejectedValue(error('unavailable'));
      await expect(service.writeChecked<Doc, string>('sections', create, isSame, MESSAGES)).resolves.toEqual({ status: 'offline', sent: STORED });
    });

    it('is written when the retry refuses because it finds our own document', async () => {
      commits = [error('unavailable')];
      getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => STORED });
      const decide = vi.fn().mockImplementationOnce(update).mockResolvedValue({ kind: 'refuse', reason: 'conflict' });
      await expect(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES)).resolves.toMatchObject({ status: 'written' });
    });

    it('stays refused when the retry finds a document of somebody else', async () => {
      commits = [error('aborted')];
      getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => ({ ...STORED, title: 'other' }) });
      const decide = vi.fn().mockImplementationOnce(update).mockResolvedValue({ kind: 'refuse', reason: 'conflict' });
      await expect(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES)).resolves.toEqual({ status: 'refused', reason: 'conflict' });
    });

    it('is written when the retried create finds its own document', async () => {
      commits = [error('unavailable')];
      get.mockResolvedValueOnce({ exists: () => false }).mockResolvedValue({ exists: () => true, data: () => STORED });
      getDocFromServerMock.mockResolvedValue({ exists: () => true, data: () => STORED });
      await expect(service.writeChecked<Doc, string>('sections', create, isSame, MESSAGES)).resolves.toMatchObject({ status: 'written', key: 'a1' });
      expect(captureMessageMock).not.toHaveBeenCalled();
      expect(set).toHaveBeenCalledTimes(1);
    });
  });

  it('is written when the toast or the comment fails or hangs', async () => {
    toast.mockRejectedValue(new Error('no toast'));
    await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES, user)).resolves.toMatchObject({ status: 'written' });
    await settled();
    expect(setDocMock).toHaveBeenCalledTimes(1);   // the comment does not wait for the toast
    toast.mockResolvedValue({ present: vi.fn() });
    setDocMock.mockRejectedValue(permissionDenied());
    await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES, user)).resolves.toMatchObject({ status: 'written' });
    setDocMock.mockReturnValue(new Promise(() => undefined));
    await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES, user)).resolves.toMatchObject({ status: 'written' });
    await settled();
  });

  describe('the sign-in', () => {
    const decide = async (read: (key: string) => Promise<Doc | null>) => { await read('a1'); return update(); };
    /** A token that cannot be refreshed: whatever needs it fails, in the transaction too. */
    const withoutToken = (code: string) => {
      getIdToken.mockRejectedValue(authError(code));
      get.mockImplementation(async () => { throw authError(code); });
    };

    it('is checked before each transaction', async () => {
      await expect(service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toMatchObject({ status: 'written' });
      expect(getIdToken).toHaveBeenCalledTimes(1);
      commits = [error('permission-denied')];
      await service.writeChecked<Doc, string>('sections', update, isSame, MESSAGES);
      expect(getIdToken).toHaveBeenCalledTimes(3);      // the App Check retry is a second transaction
    });

    it.each(['auth/network-request-failed', 'auth/timeout', 'auth/internal-error'])('is offline when the token cannot be refreshed (%s), nothing is sent', async (code) => {
      withoutToken(code);
      await expect(within(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES))).resolves.toEqual({ status: 'offline' });
      expect(runTransactionMock).not.toHaveBeenCalled();
      expect(getDocFromServerMock).not.toHaveBeenCalled();
      expect(attestAppCheckMock).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
    });

    it.each(['auth/user-token-expired', 'auth/user-disabled', 'auth/invalid-user-token', 'auth/user-not-found'])('is failed when the session has ended (%s)', async (code) => {
      withoutToken(code);
      await expect(within(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES))).resolves.toEqual({ status: 'failed' });
      expect(runTransactionMock).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ message: 'not updated' }));
    });

    it('is offline when the rejection is no Firebase error', async () => {
      getIdToken.mockRejectedValue(undefined);
      await expect(within(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES))).resolves.toEqual({ status: 'offline' });
    });

    it.each([['auth/network-request-failed', 'offline'], ['auth/user-disabled', 'failed']])('that ends during the transaction (%s) is %s, and settles', async (code, status) => {
      get.mockImplementation(async () => { throw authError(code); });
      await expect(within(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES))).resolves.toEqual({ status });
    });

    it('that ends after a commit was sent is cleared up by reading', async () => {
      commits = [error('unavailable')];
      get.mockResolvedValueOnce({ exists: () => true, data: () => STORED }).mockImplementation(async () => { throw authError('auth/network-request-failed'); });
      getDocFromServerMock.mockResolvedValueOnce({ exists: () => true, data: () => STORED }).mockRejectedValue(error('unavailable'));
      await expect(within(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES))).resolves.toMatchObject({ status: 'written' });
      commits = [error('unavailable')];
      get.mockReset().mockResolvedValueOnce({ exists: () => true, data: () => STORED }).mockImplementation(async () => { throw authError('auth/network-request-failed'); });
      await expect(within(service.writeChecked<Doc, string>('sections', decide, isSame, MESSAGES))).resolves.toEqual({ status: 'offline', sent: STORED });
    });

    it('is not needed to settle: with nobody signed in the rules decide', async () => {
      TestBed.resetTestingModule();
      const signedOut = makeService(null);
      Object.assign(TestBed.inject(ToastController), { create: toast });
      await expect(signedOut.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toMatchObject({ status: 'written' });
      commits = [error('permission-denied'), error('permission-denied')];
      getDocFromServerMock.mockRejectedValue(error('permission-denied'));
      await expect(signedOut.writeChecked<Doc, string>('sections', update, isSame, MESSAGES)).resolves.toMatchObject({ status: 'failed' });
    });
  });
});

// A tenant that reads a shared document only through the `system` sentinel is not in its
// `tenants[]`: the rules refuse the detach write, which would fail the whole batch.
describe('FirestoreService.forkModel', () => {
  const writeBatchMock = vi.mocked(writeBatch);
  let batch: { set: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>; commit: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    batch = { set: vi.fn(), update: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    writeBatchMock.mockReturnValue(batch as never);
  });

  it('creates only the copy when the tenant reads the source through system', async () => {
    const key = await makeService().forkModel<OkrModel>('categories', { okey: 'c1', name: 'N', tenants: ['system', 'bka'] } as never, {});
    expect(batch.set).toHaveBeenCalledTimes(1);
    expect(batch.set.mock.calls[0][1]).toMatchObject({ tenants: ['scs'] });
    expect(batch.update).not.toHaveBeenCalled();
    expect(batch.commit).toHaveBeenCalledTimes(1);
    expect(key).toHaveLength(20);
  });

  it('leaves a source with malformed tenants alone', async () => {
    await makeService().forkModel<OkrModel>('categories', { okey: 'c1', name: 'N', tenants: 'scs' } as never, {});
    expect(batch.set).toHaveBeenCalledTimes(1);
    expect(batch.update).not.toHaveBeenCalled();
  });

  it.each([[['system', 'scs']], [['scs', 'bka']]])('also detaches the tenant from a source listing it (%j)', async (tenants) => {
    const key = await makeService().forkModel<OkrModel>('categories', { okey: 'c1', name: 'N', tenants } as never, {});
    expect(batch.set).toHaveBeenCalledTimes(1);
    expect(batch.update).toHaveBeenCalledTimes(1);
    expect(key).toHaveLength(20);
  });

  it('uses the given newKey as the id of the copy', async () => {
    const key = await makeService().forkModel<OkrModel>('pages', { okey: 'p1', tenants: ['scs', 'bka'] } as never, {}, undefined, 'p1_scs');
    expect(key).toBe('p1_scs');
    expect(docMock).toHaveBeenCalledWith(expect.anything(), 'pages/p1_scs');
  });
});

// A bulk caller (declining many events) shows one summary itself: no toast per write, but the failure must
// still be observable, exactly as in updateModel.
describe('FirestoreService.updateFieldsFromStored error toast', () => {
  const create = vi.fn(async () => ({ present: vi.fn() }));

  async function failingWrite(...suppress: [boolean?]): Promise<unknown> {
    const svc = makeService();
    Object.assign(TestBed.inject(ToastController), { create });
    runTransactionMock.mockRejectedValueOnce(Object.assign(new Error('backend unavailable'), { code: 'unavailable' }));
    return svc.updateFieldsFromStored('calevents', 'e1', () => ({ a: 1 }), 'not saved', ...suppress);
  }

  beforeEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows the toast and reports nothing by default', async () => {
    expect(await failingWrite()).toBeUndefined();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ message: 'not saved' }));
    expect(captureMessageMock).not.toHaveBeenCalled();
  });

  it('reports the failure instead of showing a toast when suppressed', async () => {
    expect(await failingWrite(true)).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(captureMessageMock.mock.calls[0][0])
      .toBe('FirestoreService.updateFieldsFromStored(calevents/…) failed silently: unavailable');
  });
});
