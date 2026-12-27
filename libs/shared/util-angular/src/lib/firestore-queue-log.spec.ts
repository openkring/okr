import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp } from 'firebase/app';
import { doc, initializeFirestore, onSnapshot, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';
import { isFirestoreQueueRecoveryInFlight, registerFirestoreQueueRecovery } from './firestore-queue-recovery';

// The recovery relies on a log line inside the Firestore SDK. This runs the installed SDK against an
// IndexedDB that fails like WebKit's, so an SDK upgrade that changes the line fails here.

vi.mock('@okr/shared-config', () => ({
  firestoreCacheMode: () => 'persistent-multi-tab',
  requestFirestoreMemoryCache: vi.fn(),
}));
const captureMessage = vi.fn();
vi.mock('@sentry/angular', () => ({
  captureMessage: (...args: unknown[]) => captureMessage(...args),
  flush: () => new Promise(() => undefined), // never settles: the page must not reload under the test
}));

const CURSOR = "Attempt to iterate a cursor that doesn't exist";

/** An IndexedDB that opens, and then fails every request with WebKit's UnknownError. */
function brokenIndexedDb(): unknown {
  const settle = (outcome: 'onsuccess' | 'onerror', state: object) => {
    const request = { ...state } as Record<string, (event: { target: object }) => void>;
    queueMicrotask(() => request[outcome]?.({ target: request }));
    return request;
  };
  const fail = () => settle('onerror', { error: new DOMException(CURSOR, 'UnknownError') });
  const transaction = () => ({ error: null, abort: () => undefined, objectStore: () => ({ get: fail, put: fail }) });
  return {
    open: () => settle('onsuccess', { result: { transaction, close: () => undefined } }),
    deleteDatabase: () => settle('onsuccess', {}),
  };
}

/** What stays unhandled is the point of the test, so keep it from vitest, which would fail the run. */
const rejections: { reason: unknown; recoveryInFlight: boolean }[] = [];
const vitestListeners = process.listeners('unhandledRejection');

beforeEach(() => {
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', (reason) => rejections.push({ reason, recoveryInFlight: isFirestoreQueueRecoveryInFlight() }));
  vi.stubEnv('USE_MOCK_PERSISTENCE', 'YES'); // the SDK's own switch for IndexedDB in its Node build
  vi.stubGlobal('indexedDB', brokenIndexedDb());
});

afterEach(() => {
  process.removeAllListeners('unhandledRejection');
  vitestListeners.forEach((listener) => process.on('unhandledRejection', listener));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('the SDK logs a failed queue before its raw rejection arrives (KRING-W, KRING-1G)', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  registerFirestoreQueueRecovery();
  const app = initializeApp({ projectId: 'queue-log', apiKey: 'x', appId: 'x' }, 'queue-log');
  const firestore = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  onSnapshot(doc(firestore, 'a/b'), () => undefined, () => undefined);

  await vi.waitFor(() => expect(rejections.length).toBeGreaterThan(0));
  expect(rejections[0]).toMatchObject({ reason: { name: 'UnknownError', message: CURSOR }, recoveryInFlight: true });
  expect(captureMessage).toHaveBeenCalledOnce();
  expect(captureMessage.mock.calls[0][1].extra.assertion).toContain(CURSOR);

  // The queue really is dead: the next call throws the assertion.
  expect(() => onSnapshot(doc(firestore, 'a/c'), () => undefined)).toThrow(/INTERNAL ASSERTION FAILED.*b815/);
  await deleteApp(app).catch(() => undefined);
});
