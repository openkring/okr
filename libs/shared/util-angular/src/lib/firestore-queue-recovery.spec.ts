import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRESTORE_QUEUE_RELOAD_KEY, isFirestoreQueueFailure } from './firestore-queue-recovery';

type Recovery = typeof import('./firestore-queue-recovery');
let recoverFromFirestoreQueueFailure: Recovery['recoverFromFirestoreQueueFailure'];
let isFirestoreQueueRecoveryInFlight: Recovery['isFirestoreQueueRecoveryInFlight'];
let registerFirestoreQueueRecovery: Recovery['registerFirestoreQueueRecovery'];

/** Every test is a fresh page: the in-flight flag lives in the module. */
async function loadPage(): Promise<void> {
  vi.resetModules();
  ({ recoverFromFirestoreQueueFailure, isFirestoreQueueRecoveryInFlight, registerFirestoreQueueRecovery } =
    await import('./firestore-queue-recovery'));
}

const cacheMode = vi.fn();
const requestMemory = vi.fn();
vi.mock('@okr/shared-config', () => ({
  firestoreCacheMode: () => cacheMode(),
  requestFirestoreMemoryCache: () => requestMemory(),
}));

const captureMessage = vi.fn();
const flush = vi.fn((_timeout?: number) => Promise.resolve(true));
vi.mock('@sentry/angular', () => ({
  captureMessage: (...args: unknown[]) => captureMessage(...args),
  flush: (timeout?: number) => flush(timeout),
}));

type FirebaseLog = { type: string; message: string };
let firebaseLog: (log: FirebaseLog) => void;
vi.mock('firebase/app', () => ({ onLog: (callback: typeof firebaseLog) => { firebaseLog = callback; } }));

/** The real SCS-4P event: the b815 assertion carrying the underlying fault in its CONTEXT. */
const B815 =
  'FIRESTORE (12.16.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815) CONTEXT: ' +
  '{"el":"TypeError: Cannot read properties of null (reading \'isCorePipeline\')"}';

describe('isFirestoreQueueFailure', () => {
  it('matches the b815 assertion that means the queue is dead', () => {
    expect(isFirestoreQueueFailure(new Error(B815))).toBe(true);
    expect(isFirestoreQueueFailure(B815)).toBe(true);
  });

  it('matches other Firestore internal assertions and other SDK versions', () => {
    // The underlying fault differs per incident; the assertion is the reliable signal.
    expect(isFirestoreQueueFailure(new Error('FIRESTORE (12.19.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: ca9)'))).toBe(true);
    expect(isFirestoreQueueFailure({ message: 'FIRESTORE (11.0.1) INTERNAL ASSERTION FAILED: x' })).toBe(true);
  });

  it('ignores unrelated errors', () => {
    // The bare TypeError is NOT a queue failure — it is the cause, and the SDK swallows it
    // into the assertion's CONTEXT. Reloading on it alone would fire on unrelated null reads.
    expect(isFirestoreQueueFailure(new Error("Cannot read properties of null (reading 'isCorePipeline')"))).toBe(false);
    expect(isFirestoreQueueFailure(new Error('Missing or insufficient permissions.'))).toBe(false);
    expect(isFirestoreQueueFailure(null)).toBe(false);
    expect(isFirestoreQueueFailure(undefined)).toBe(false);
    expect(isFirestoreQueueFailure({})).toBe(false);
  });
});

describe('recoverFromFirestoreQueueFailure', () => {
  const reload = vi.fn();

  beforeEach(async () => {
    await loadPage();
    cacheMode.mockReset().mockReturnValue('persistent-multi-tab');
    requestMemory.mockReset();
    sessionStorage.clear();
    reload.mockClear();
    captureMessage.mockClear();
    flush.mockClear();
    // jsdom's location.reload is a non-configurable no-op; swap it for a spy.
    Object.defineProperty(window, 'location', { value: { reload, href: 'https://app.seeclub.org/public/welcome' }, writable: true, configurable: true });
  });

  afterEach(() => vi.restoreAllMocks());

  it('reports the failure and reloads once', async () => {
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(true);
    expect(captureMessage).toHaveBeenCalledOnce();
    // The assertion text is kept verbatim — it is the only place the real cause appears.
    expect(captureMessage.mock.calls[0][1].extra.assertion).toContain('isCorePipeline');
    expect(sessionStorage.getItem(FIRESTORE_QUEUE_RELOAD_KEY)).not.toBeNull();
    // The reload waits for the flush so the report is not lost with the page.
    expect(reload).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('suppresses the flood: the queue keeps asserting until the page is gone', async () => {
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(true);
    // Every later assertion in the same incident is a duplicate of one already reported.
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(false);
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(false);
    expect(captureMessage).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('sets the in-flight flag so beforeSend can drop the raw assertions', () => {
    recoverFromFirestoreQueueFailure(new Error(B815));
    expect(isFirestoreQueueRecoveryInFlight()).toBe(true);
  });

  it('does not reload for unrelated errors', () => {
    expect(recoverFromFirestoreQueueFailure(new Error('Missing or insufficient permissions.'))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('keeps the persistent cache on a first failure', () => {
    recoverFromFirestoreQueueFailure(new Error(B815));
    recoverFromFirestoreQueueFailure(new Error(B815)); // the flood of the same page is no repeat
    expect(requestMemory).not.toHaveBeenCalled();
    expect(captureMessage.mock.calls[0][1].tags).toMatchObject({ firestoreCache: 'persistent-multi-tab', firestoreMemoryFallback: 'false' });
  });

  it('restarts on the memory cache when the reload did not help (KRING-W)', async () => {
    sessionStorage.setItem(FIRESTORE_QUEUE_RELOAD_KEY, String(Date.now() - 12_000));
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(true);
    expect(requestMemory).toHaveBeenCalledOnce();
    expect(captureMessage.mock.calls[0][1].tags.firestoreMemoryFallback).toBe('true');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('never loops: a repeat failure on the memory cache stays reportable', () => {
    cacheMode.mockReturnValue('memory-fallback');
    sessionStorage.setItem(FIRESTORE_QUEUE_RELOAD_KEY, String(Date.now() - 61_000));
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(false);
    expect(isFirestoreQueueRecoveryInFlight()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when the fallback cannot be stored', () => {
    requestMemory.mockImplementation(() => { throw new Error('denied'); });
    sessionStorage.setItem(FIRESTORE_QUEUE_RELOAD_KEY, String(Date.now() - 12_000));
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('ends a failure on every start after two reloads (KRING-Q)', async () => {
    requestMemory.mockImplementation(() => cacheMode.mockReturnValue('memory-fallback'));
    for (const recovered of [true, true, false, false]) {
      await loadPage();
      expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(recovered);
    }
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(requestMemory).toHaveBeenCalledOnce();
  });

  it('treats a failure after the repeat window as a new incident', async () => {
    sessionStorage.setItem(FIRESTORE_QUEUE_RELOAD_KEY, String(Date.now() - 11 * 60_000));
    expect(recoverFromFirestoreQueueFailure(new Error(B815))).toBe(true);
    expect(requestMemory).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });
});

describe('registerFirestoreQueueRecovery', () => {
  const reload = vi.fn();

  beforeEach(async () => {
    await loadPage();
    cacheMode.mockReset().mockReturnValue('persistent-multi-tab');
    requestMemory.mockReset();
    sessionStorage.clear();
    reload.mockClear();
    Object.defineProperty(window, 'location', { value: { reload, href: 'https://app.seeclub.org/' }, writable: true, configurable: true });
  });

  it('recovers from the global error event the assertion actually arrives on', async () => {
    registerFirestoreQueueRecovery();
    // SCS-4P's events all carry mechanism auto.browser.global_handlers.onerror.
    window.dispatchEvent(new ErrorEvent('error', { error: new Error(B815), message: B815 }));
    await vi.waitFor(() => expect(reload).toHaveBeenCalled());
  });

  const CURSOR = "UnknownError: Attempt to iterate a cursor that doesn't exist";
  const QUEUE_LOG = { type: '@firebase/firestore', message: `Firestore (12.16.0): INTERNAL UNHANDLED ERROR:  ${CURSOR}` };

  it('recovers when the SDK logs the queue failure, without waiting for the assertion (KRING-W)', async () => {
    captureMessage.mockClear();
    registerFirestoreQueueRecovery();
    firebaseLog(QUEUE_LOG);
    expect(isFirestoreQueueRecoveryInFlight()).toBe(true);
    expect(captureMessage.mock.calls[0][1].extra.assertion).toContain(CURSOR);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it('ignores the raw IndexedDB rejection, which may be the Matrix store\'s, and other Firebase logs', () => {
    registerFirestoreQueueRecovery();
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: new DOMException(CURSOR, 'UnknownError') }));
    firebaseLog({ ...QUEUE_LOG, type: '@firebase/auth' });
    firebaseLog({ ...QUEUE_LOG, message: 'Firestore (12.16.0): Could not reach Cloud Firestore backend.' });
    expect(isFirestoreQueueRecoveryInFlight()).toBe(false);
  });

  it('leaves a queue that fails while the page is leaving alone', () => {
    registerFirestoreQueueRecovery();
    window.dispatchEvent(new Event('pagehide'));
    firebaseLog(QUEUE_LOG);
    window.dispatchEvent(new Event('pageshow'));
    expect(isFirestoreQueueRecoveryInFlight()).toBe(false);
  });
});
