import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityCountersCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()), getFirestore: () => dbRef.current,
}));
vi.mock('firebase-functions/v2', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const store = vi.hoisted(() => ({ download: vi.fn(), opened: [] as string[] }));
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: (b: string) => ({ file: (f: string) => { store.opened.push(`${b}/${f}`); return { download: store.download }; } }) }),
}));
vi.mock('./operator-push', () => ({ HEALTH_DOC_ID: 'health' }));

import { noteAuditHeartbeat, sendAuditHeartbeat } from './audit-heartbeat';
import { resetRuntimeAccount } from './runtime-account';
import type { SweepContext } from './sweep-step';

const HEALTH = `${SecurityCountersCollection}/health`;
const send = (at: string) => sendAuditHeartbeat({ now: new Date(at) } as SweepContext);
let db: FakeFirestore;

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  store.download.mockReset().mockResolvedValue([Buffer.from('ok')]);
  store.opened.length = 0;
  resetRuntimeAccount();
  vi.stubEnv('SECURITY_CANARY_BUCKET', 'decoy');
  vi.stubEnv('SECURITY_RUNTIME_SA', 'runtime@proj-test.iam.gserviceaccount.com');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('sendAuditHeartbeat', () => {
  it('reads exactly the heartbeat object once per run and keeps the start of the series', async () => {
    await send('2026-12-18T10:00:00.000Z');
    await send('2026-12-18T10:10:00.000Z');
    expect(store.opened).toEqual(['decoy/heartbeat', 'decoy/heartbeat']);
    expect(store.download).toHaveBeenCalledTimes(2);
    expect(db.dump(HEALTH)).toEqual({ heartbeatAt: '2026-12-18T10:10:00.000Z', heartbeatFrom: '2026-12-18T10:00:00.000Z' });
  });

  it('a break of more than 30 minutes starts a new series', async () => {
    await send('2026-12-18T10:00:00.000Z');
    await send('2026-12-18T11:00:00.000Z');
    expect(db.dump(HEALTH)).toMatchObject({ heartbeatFrom: '2026-12-18T11:00:00.000Z' });
  });

  it('does nothing without a canary bucket', async () => {
    vi.stubEnv('SECURITY_CANARY_BUCKET', ' ');
    await send('2026-12-18T10:00:00.000Z');
    expect(store.download).not.toHaveBeenCalled();
    expect(db.dump(HEALTH)).toBeUndefined();
  });

  it('reads nothing while our own account is unknown, and fails the step', async () => {
    vi.stubEnv('SECURITY_RUNTIME_SA', '');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no metadata server')));
    await expect(send('2026-12-18T10:00:00.000Z')).rejects.toMatchObject({ code: 'own-account-unknown' });
    expect(store.download).not.toHaveBeenCalled();
  });

  it('a failed or hanging read fails the step and is no heartbeat', async () => {
    store.download.mockRejectedValue(Object.assign(new Error('no'), { code: 403 }));
    await expect(send('2026-12-18T10:00:00.000Z')).rejects.toMatchObject({ code: 403 });
    vi.useFakeTimers();
    store.download.mockReturnValue(new Promise(() => undefined));
    const hanging = expect(send('2026-12-18T10:00:00.000Z')).rejects.toMatchObject({ code: 'heartbeat-timeout' });
    await vi.advanceTimersByTimeAsync(10_000);
    await hanging;
    expect(db.dump(HEALTH)).toBeUndefined();
  });
});

describe('noteAuditHeartbeat', () => {
  it('keeps the other fields of the health doc', async () => {
    db.seed(HEALTH, { sweepAt: 'x' });
    await noteAuditHeartbeat(new Date('2026-12-18T10:00:00.000Z'));
    expect(db.dump(HEALTH)).toEqual({ sweepAt: 'x', auditAt: '2026-12-18T10:00:00.000Z' });
  });
});
