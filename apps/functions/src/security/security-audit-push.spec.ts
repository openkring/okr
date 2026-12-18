// The audit path down to the push (real raiseEvent, raiseAndNotify and notifyOperators): what the event subject separates.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecurityEventCollection, UserCollection } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: (await import('./testing/firestore-fake')).FakeFieldValue,
}));
vi.mock('firebase-functions/v2', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
const pushMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../srv/push', () => ({ pushToPersons: pushMock.fn }));

import { handleAuditMessage } from './security-audit';

const ADMIN = 'ops@example.ch';
const ownerGranted = (insertId: string, principal = ADMIN) => ({
  insertId, timestamp: '2026-12-18T11:50:00Z', logName: 'projects/proj-test/logs/x',
  protoPayload: {
    serviceName: 'cloudresourcemanager.googleapis.com', methodName: 'SetIamPolicy', resourceName: 'projects/proj-test',
    authenticationInfo: { principalEmail: principal }, status: {},
    serviceData: { policyDelta: { bindingDeltas: [{ action: 'ADD', role: 'roles/owner', member: 'user:x@example.ch' }] } },
  },
});
const auditOff = (insertId: string) => ({
  ...ownerGranted(insertId),
  protoPayload: {
    ...ownerGranted(insertId).protoPayload,
    serviceData: { policyDelta: { auditConfigDeltas: [{ action: 'REMOVE', service: 'allServices', logType: 'DATA_READ' }] } },
  },
});
const send = (json: unknown) => handleAuditMessage({ data: { message: { json, messageId: 'm' } } });

let db: FakeFirestore;
const events = () => db.ids(SecurityEventCollection).map((id) => db.dump(`${SecurityEventCollection}/${id}`) as { rules: string[]; count: number });

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'));
  vi.stubEnv('GCLOUD_PROJECT', 'proj-test');
  vi.stubEnv('SECURITY_RUNTIME_SA', 'runtime@proj-test.iam.gserviceaccount.com');
  pushMock.fn.mockReset().mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
  db.seed(`${UserCollection}/op1`, { tenants: ['bka'], roles: { admin: true }, personKey: 'op-person' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('securityAudit: one push per rule, principal and resource', () => {
  it('two rules on the same project give two events and two pushes', async () => {
    await send(ownerGranted('a'));
    await send(auditOff('b'));
    expect(events().map((e) => e.rules).sort()).toEqual([['iamChange'], ['recoveryTampering']]);
    expect(pushMock.fn).toHaveBeenCalledTimes(2);
  });

  it('the same rule by the same principal twice stays one event and one push', async () => {
    await send(ownerGranted('a'));
    await send(ownerGranted('b'));
    expect(events()).toHaveLength(1);
    expect(events()[0].count).toBe(2);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
  });

  it('the same rule and resource by another principal is its own event and push', async () => {
    await send(ownerGranted('a'));
    await send(ownerGranted('b', 'stranger@example.ch'));
    expect(events()).toHaveLength(2);
    expect(pushMock.fn).toHaveBeenCalledTimes(2);
  });
});
