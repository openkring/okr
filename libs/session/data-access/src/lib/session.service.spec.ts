import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import type { SessionModel } from '@okr/shared-models';

const ensureAppCheckTokenMock = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
const callableMock = vi.hoisted(() => vi.fn<(data: Record<string, unknown>) => Promise<{ data: { sessionKey: string } }>>());

// the registerSession callable (spec 1.228); rejected by default, so the tests below exercise the
// direct-write fallback unless they opt in
vi.mock('firebase/functions', () => ({
  getFunctions: () => ({}),
  httpsCallable: () => (data: Record<string, unknown>) => callableMock(data),
}));

// Keep the real ENV injection token; only the attestation pre-flight is stubbed.
vi.mock('@okr/shared-config', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return { ...actual, activeFirebaseApp: () => ({}), ensureAppCheckToken: () => ensureAppCheckTokenMock() };
});

vi.mock('@okr/shared-util-angular', () => ({
  isBrowser: () => true,
  getBrowser: () => 'chrome',
  isIOS: () => false,
  isAndroid: () => false,
  isMacOS: () => true,
  isSafari: () => false,
  isNativePlatform: () => false,
  CURRENT_APP_VERSION: '0.0.0-test',
}));

import { SessionService } from './session.service';

const createModelMock = vi.fn<(...args: unknown[]) => Promise<string | undefined>>();
const updateModelMock = vi.fn<(...args: unknown[]) => Promise<string | undefined>>();

function makeService(): SessionService {
  TestBed.configureTestingModule({
    providers: [
      SessionService,
      { provide: PLATFORM_ID, useValue: 'browser' },
      { provide: ENV, useValue: { tenantId: 'elab', firebase: { projectId: 'bkaiser-org' } } },
      {
        provide: FirestoreService,
        useValue: { createModel: (...a: unknown[]) => createModelMock(...a), updateModel: (...a: unknown[]) => updateModelMock(...a) },
      },
    ],
  });
  return TestBed.inject(SessionService);
}

describe('SessionService.startSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    vi.useFakeTimers();
    createModelMock.mockResolvedValue('s1');
    updateModelMock.mockResolvedValue('s1');
    callableMock.mockReset().mockRejectedValue(new Error('registerSession unavailable'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes the session once attestation succeeds', async () => {
    ensureAppCheckTokenMock.mockResolvedValue(true);
    const svc = makeService();

    await svc.startSession();

    expect(createModelMock).toHaveBeenCalledTimes(1);
    expect(svc.hasActiveSession).toBe(true);
  });

  it('leaves the server-owned country and asn out of the direct-create fallback', async () => {
    ensureAppCheckTokenMock.mockResolvedValue(true);
    const svc = makeService();

    await svc.startSession();

    const payload = createModelMock.mock.calls[0][1] as Record<string, unknown>;
    expect('country' in payload).toBe(false);
    expect('asn' in payload).toBe(false);
    expect('endedBy' in payload).toBe(false);
  });

  // Writing without an App Check token is what produced the PERMISSION_DENIED noise (SCS-8M):
  // the SDK sends a placeholder token and Firestore rejects the write without retrying it.
  it('does not write while attestation is unavailable, and retries after the backoff', async () => {
    ensureAppCheckTokenMock.mockResolvedValueOnce(false).mockResolvedValue(true);
    const svc = makeService();

    const pending = svc.startSession();
    await vi.advanceTimersByTimeAsync(0);
    expect(createModelMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    expect(createModelMock).toHaveBeenCalledTimes(1);
    expect(svc.hasActiveSession).toBe(true);
  });

  it('gives up without writing when attestation never succeeds', async () => {
    ensureAppCheckTokenMock.mockResolvedValue(false);
    const svc = makeService();

    const pending = svc.startSession();
    await vi.advanceTimersByTimeAsync(12000);
    await pending;

    expect(createModelMock).not.toHaveBeenCalled();
    expect(svc.hasActiveSession).toBe(false);
  });

  // With a valid token a rejection is a genuine failure — FirestoreService already reported it,
  // so a retry would only report it a second and third time.
  it('does not retry a write that failed despite a valid token', async () => {
    ensureAppCheckTokenMock.mockResolvedValue(true);
    createModelMock.mockResolvedValue(undefined);
    const svc = makeService();

    const pending = svc.startSession();
    await vi.advanceTimersByTimeAsync(12000);
    await pending;

    expect(createModelMock).toHaveBeenCalledTimes(1);
    expect(svc.hasActiveSession).toBe(false);
  });
});

describe('SessionService update writes', () => {
  const fetchMock = vi.fn(() => Promise.resolve({} as Response));

  /** A started session, so the update paths have something to write. */
  async function startedService(): Promise<SessionService> {
    ensureAppCheckTokenMock.mockResolvedValue(true);
    const svc = makeService();
    await svc.startSession();
    ensureAppCheckTokenMock.mockReset();
    return svc;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    vi.useFakeTimers();
    createModelMock.mockResolvedValue('s1');
    updateModelMock.mockResolvedValue('s1');
    callableMock.mockReset().mockRejectedValue(new Error('registerSession unavailable'));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('writes the login upgrade when attestation succeeds', async () => {
    const svc = await startedService();
    ensureAppCheckTokenMock.mockResolvedValue(true);

    await svc.upgradeSession({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['elab'] } as never);

    expect(updateModelMock).toHaveBeenCalledTimes(1);
  });

  it('leaves a login of another tenant alone: registerSession would refuse it, AppStore signs it out', async () => {
    const svc = await startedService();
    ensureAppCheckTokenMock.mockResolvedValue(true);

    await svc.upgradeSession({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['scs'] } as never);

    expect(updateModelMock).not.toHaveBeenCalled();
  });

  // Skipping is safe: userKey/userEmail are on the in-memory session and the next heartbeat
  // carries them — unlike a write without a token, which is rejected and lost.
  it('skips the login upgrade without a token', async () => {
    const svc = await startedService();
    ensureAppCheckTokenMock.mockResolvedValue(false);

    await svc.upgradeSession({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['elab'] } as never);

    expect(updateModelMock).not.toHaveBeenCalled();
  });

  it('skips a heartbeat without a token and writes the next one', async () => {
    await startedService();
    ensureAppCheckTokenMock.mockResolvedValueOnce(false).mockResolvedValue(true);

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(updateModelMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(updateModelMock).toHaveBeenCalledTimes(1);
  });

  it('writes the session end when attestation succeeds', async () => {
    const svc = await startedService();
    ensureAppCheckTokenMock.mockResolvedValue(true);

    await svc.endSession();

    expect(updateModelMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // On unload there is no time to back off, so the close-out goes to the endSession function.
  it('falls back to the beacon when the session end has no token', async () => {
    const svc = await startedService();
    ensureAppCheckTokenMock.mockResolvedValue(false);

    await svc.endSession();

    expect(updateModelMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // BKA-D: registerSession stamped the uid while this copy still had '' — blanking it is refused
  it('never blanks userKey/userEmail on an anonymous update', async () => {
    const svc = await startedService();
    ensureAppCheckTokenMock.mockResolvedValue(true);

    await svc.endSession();

    const written = updateModelMock.mock.calls[0][1] as Record<string, unknown>;
    expect(written).not.toHaveProperty('userKey');
    expect(written).not.toHaveProperty('userEmail');
    expect(written['isActive']).toBe(false);
  });

  it('applies a login that arrived while the session was still starting', async () => {
    ensureAppCheckTokenMock.mockResolvedValue(true);
    const svc = makeService();
    const starting = svc.startSession();
    await svc.upgradeSession({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['elab'] } as never); // session not recorded yet
    await starting;

    const written = updateModelMock.mock.calls[0][1] as Record<string, unknown>;
    expect(written['userKey']).toBe('u1');
    expect(written['userEmail']).toBe('a@b.ch');
  });
});

describe('SessionService with registerSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.resetTestingModule();
    vi.useFakeTimers();
    createModelMock.mockResolvedValue('s1');
    updateModelMock.mockResolvedValue('s1');
    ensureAppCheckTokenMock.mockResolvedValue(true);
    callableMock.mockReset().mockResolvedValue({ data: { sessionKey: 'srv1' } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the session through the callable and writes nothing directly', async () => {
    const svc = makeService();
    await svc.startSession();

    expect(callableMock).toHaveBeenCalledWith({
      phase: 'start', tenantId: 'elab', browser: 'chrome', os: 'macos', platform: 'web', appVersion: '0.0.0-test',
    });
    expect(createModelMock).not.toHaveBeenCalled();
    expect(svc.hasActiveSession).toBe(true);
  });

  it('sends the heartbeat through the callable and adopts a replacement key', async () => {
    const svc = makeService();
    await svc.startSession();
    callableMock.mockResolvedValue({ data: { sessionKey: 'srv2' } });

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(callableMock).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'heartbeat', sessionKey: 'srv1' }));
    expect(updateModelMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(callableMock).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'heartbeat', sessionKey: 'srv2' }));
  });

  it('re-stamps the start when a heartbeat is answered with a fresh session', async () => {
    const svc = makeService();
    await svc.startSession();
    const startedAtOfFirst = (svc as unknown as { session: SessionModel }).session.startedAt;
    callableMock.mockResolvedValueOnce({ data: { sessionKey: 'srv2' } }).mockRejectedValue(new Error('internal'));

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000); // adopts srv2
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000); // falls back to the direct write

    const written = updateModelMock.mock.calls[0][1] as Record<string, unknown>;
    expect(written['okey']).toBe('srv2');
    expect(written['startedAt']).toMatch(/^\d{14}$/);
    expect(written['startedAt']).not.toBe(startedAtOfFirst);
    expect((written['startedAt'] as string) < (written['lastSeenAt'] as string)).toBe(true);
  });

  it('sends the login upgrade as a heartbeat through the callable', async () => {
    const svc = makeService();
    await svc.startSession();

    await svc.upgradeSession({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['elab'] } as never);

    expect(callableMock).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'heartbeat', sessionKey: 'srv1' }));
    expect(updateModelMock).not.toHaveBeenCalled();
  });

  // BKA-D (2026-12-22): the user doc re-emitted while the tab was hidden (no session), then the user
  // signed out; the next, anonymous session took over that user and the rules refused its close-out
  it('forgets a waiting login on sign-out, also without a session', async () => {
    const svc = makeService();
    await svc.startSession();
    await svc.endSession(); // tab hidden
    await svc.upgradeSession({ okey: 'u1', loginEmail: 'a@b.ch', tenants: ['elab'] } as never);
    await svc.endSession(); // signed out
    updateModelMock.mockClear();

    await svc.startSession(); // tab visible again, anonymous
    await svc.endSession();

    const written = updateModelMock.mock.calls[0][1] as Record<string, unknown>;
    expect(written).not.toHaveProperty('userKey');
    expect(written).not.toHaveProperty('userEmail');
  });

  it('falls back to the direct write when the callable fails, without touching country or asn', async () => {
    const svc = makeService();
    await svc.startSession();
    callableMock.mockRejectedValue(new Error('internal'));

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(updateModelMock).toHaveBeenCalledTimes(1);
    const written = updateModelMock.mock.calls[0][1] as Record<string, unknown>;
    expect(written['okey']).toBe('srv1');
    expect(written).not.toHaveProperty('country');
    expect(written).not.toHaveProperty('asn');
  });

  it('falls back to the direct create when the callable fails on start', async () => {
    callableMock.mockRejectedValue(new Error('not-found'));
    const svc = makeService();
    await svc.startSession();

    expect(createModelMock).toHaveBeenCalledTimes(1);
    expect(svc.hasActiveSession).toBe(true);
  });
});
