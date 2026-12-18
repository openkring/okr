import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EventUtil from '@okr/security-event-util';
import { SecurityActivityCollection, SecurityCountersCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));

const auth = vi.hoisted(() => ({ byEmail: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUserByEmail: auth.byEmail }) }));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', async (importOriginal) => ({ ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: log }));

vi.mock('./geo', () => ({
  EMPTY_GEO: { country: '', asn: 0, asnOrg: '' },
  geoLookup: async () => ({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }),
}));

const raiseMock = vi.hoisted(() => ({ raise: vi.fn() }));
vi.mock('./raise-and-notify', () => ({ raiseAndNotify: raiseMock.raise }));

const classifier = vi.hoisted(() => ({ error: undefined as unknown }));
vi.mock('@okr/security-event-util', async (importOriginal) => {
  const original = await importOriginal<typeof EventUtil>();
  return {
    ...original,
    classifyAuditEntry: (e: unknown, ctx: EventUtil.AuditContext) => {
      if (classifier.error === undefined) return original.classifyAuditEntry(e, ctx);
      ctx.onError?.(classifier.error);
      return null;
    },
  };
});

import { hash16 } from './counters';
import { handleAuditMessage, resetRuntimeAccount, securityAudit } from './security-audit';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const AT = '2026-12-18T11:50:00.123456789Z';
const RUNTIME = 'runtime@proj-test.iam.gserviceaccount.com';
const ADMIN = 'ops@example.ch';
const MEMBER = 'anna@example.ch';
const IP = '203.0.113.5';

type Entry = Record<string, unknown>;
const entry = (pp: Entry, over: Entry = {}): Entry => ({
  insertId: 'ins-1', timestamp: AT, logName: 'projects/proj-test/logs/cloudaudit.googleapis.com%2Factivity',
  protoPayload: { authenticationInfo: { principalEmail: ADMIN }, requestMetadata: { callerIp: IP, callerSuppliedUserAgent: 'UA' }, status: {}, ...pp },
  ...over,
});
const keyCreated = (over: Entry = {}) => entry({
  serviceName: 'iam.googleapis.com', methodName: 'google.iam.admin.v1.CreateServiceAccountKey', resourceName: 'projects/-/serviceAccounts/123',
}, over);
const rulesRelease = (over: Entry = {}) => entry({
  serviceName: 'firebaserules.googleapis.com', methodName: 'google.firebase.rules.v1.FirebaseRulesService.UpdateRelease',
  resourceName: 'projects/proj-test/releases/cloud.firestore',
}, over);
const secretRead = (principal: string) => entry({
  serviceName: 'secretmanager.googleapis.com', methodName: 'google.cloud.secretmanager.v1.SecretManagerService.AccessSecretVersion',
  resourceName: 'projects/1/secrets/S/versions/1', authenticationInfo: { principalEmail: principal },
});
const accountInfo = (request: Entry, principal?: string) => entry({
  serviceName: 'identitytoolkit.googleapis.com', methodName: 'google.cloud.identitytoolkit.v1.AccountManagementService.SetAccountInfo',
  resourceName: 'projects/proj-test', request, authenticationInfo: principal ? { principalEmail: principal } : {},
});

const send = (json: unknown, messageId = 'm1') => handleAuditMessage({ data: { message: { json, messageId } } });

let db: FakeFirestore;
const fetchMock = vi.fn();
const ids = () => db.ids(SecurityActivityCollection);
const activity = (id = ids()[0]) => db.dump(`${SecurityActivityCollection}/${id}`) as unknown as SecurityActivityModel;
const raised = () => raiseMock.raise.mock.calls.map((c) => c[0] as RaiseEventInput);
const options = () => raiseMock.raise.mock.calls.map((c) => c[1] as { autoLock?: boolean } | undefined);
const openWindow = (from: string, until: string) =>
  db.seed(`${SecurityCountersCollection}/deployWindow`, { kind: 'deploy', from, until });
const logged = () => JSON.stringify([log.info, log.warn, log.error].map((f) => f.mock.calls));

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubEnv('GCLOUD_PROJECT', 'proj-test');
  vi.stubEnv('SECURITY_RUNTIME_SA', RUNTIME);
  vi.stubEnv('SECURITY_TRUSTED_EXPORTERS', '');
  vi.stubEnv('SECURITY_CANARY_BUCKET', '');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockRejectedValue(new Error('no metadata server'));
  resetRuntimeAccount();
  classifier.error = undefined;
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  auth.byEmail.mockReset().mockRejectedValue(Object.assign(new Error('none'), { code: 'auth/user-not-found' }));
  for (const f of Object.values(log)) f.mockReset();
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { registered: true } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('securityAudit: options', () => {
  it('listens on the topic in Zurich without retry', () => {
    const endpoint = (securityAudit as unknown as { __endpoint: { region: string[]; eventTrigger: { eventFilters: Entry; retry: boolean } } }).__endpoint;
    expect(endpoint.region).toEqual(['europe-west6']);
    expect(endpoint.eventTrigger).toMatchObject({ eventFilters: { topic: 'security-audit' }, retry: false });
  });
});

describe('securityAudit: findings', () => {
  it('records and raises a W finding once per insertId, with autoLock outside a window', async () => {
    await send(keyCreated());
    await send(keyCreated(), 'm2');
    expect(ids()).toEqual([`audit_${hash16('ins-1')}`]);
    expect(activity()).toMatchObject({ type: 'ransomware', at: '2026-12-18T11:50:00.123Z', tenants: ['system'], uid: '', ip: IP, functionName: 'securityAudit' });
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({
      type: 'ransomware', tenants: [], subject: 'projects/-/serviceAccounts/123', rules: ['iamChange'], score: 90,
      activityKey: `audit_${hash16('ins-1')}`, at: new Date('2026-12-18T11:50:00.123Z'),
      fields: { ip: IP, details: {
        signal: 'iamChange', method: 'google.iam.admin.v1.CreateServiceAccountKey', principal: ADMIN, resource: 'projects/-/serviceAccounts/123',
      } },
    });
    expect(options()[0]).toEqual({ autoLock: true });
  });

  it('raises a W finding inside a window without autoLock', async () => {
    openWindow('2026-12-18T11:45:00.000Z', '2026-12-18T11:55:00.000Z'); // closed by now, open at the act
    await send(keyCreated());
    expect(raised()).toHaveLength(1);
    expect(options()[0]).toEqual({ autoLock: false });
  });

  it('a C finding inside a window is an infraChange activity only', async () => {
    openWindow('2026-12-18T11:45:00.000Z', '2026-12-18T11:55:00.000Z');
    await send(rulesRelease());
    expect(activity()).toMatchObject({ type: 'infraChange', details: { signal: 'rulesRelease', window: 'deploy' } });
    expect(raised()).toEqual([]);
  });

  it('a C finding outside a window raises infraChange and never locks', async () => {
    openWindow('2026-12-18T11:55:00.000Z', '2026-12-18T12:30:00.000Z'); // open now, not at the act
    await send(rulesRelease());
    expect(raised()[0]).toMatchObject({ type: 'infraChange', rules: ['rulesRelease'], score: 60 });
    expect(options()[0]).toEqual({ autoLock: false });
  });

  it.each([undefined, 'nonsense', 42])('a missing or malformed timestamp (%s) counts as now', async (timestamp) => {
    openWindow('2026-12-18T11:59:00.000Z', '2026-12-18T12:30:00.000Z');
    await send(rulesRelease({ timestamp }));
    expect(activity().at).toBe(NOW.toISOString());
    expect(raised()).toEqual([]);
  });

  it('falls back to the message id when the entry has no insertId', async () => {
    await send(keyCreated({ insertId: undefined }), 'm7');
    await send(keyCreated({ insertId: undefined }), 'm7');
    expect(ids()).toEqual([`audit_${hash16('m7')}`]);
    expect(raised()).toHaveLength(1);
  });

  it('keeps a caller address that is no IP off the record', async () => {
    const e = keyCreated();
    (e['protoPayload'] as Entry)['requestMetadata'] = { callerIp: 'gce-internal-ip' };
    await send(e);
    expect(activity().ip).toBe('');
  });

  it('reads the trusted exporters and the canary bucket from the environment', async () => {
    vi.stubEnv('SECURITY_TRUSTED_EXPORTERS', `x@example.ch, ${ADMIN}`);
    vi.stubEnv('SECURITY_CANARY_BUCKET', 'decoy');
    await send(entry({ serviceName: 'firestore.googleapis.com', methodName: 'google.firestore.admin.v1.FirestoreAdmin.ExportDocuments', resourceName: 'db' }));
    expect(raised()).toEqual([]);
    await send(entry({ serviceName: 'storage.googleapis.com', methodName: 'storage.objects.get', resourceName: 'projects/_/buckets/decoy/objects/a' }));
    expect(raised()[0]).toMatchObject({ rules: ['canary'], score: 100 });
  });
});

describe('securityAudit: bad input and failures', () => {
  it.each([undefined, null, 'x', 7, [], {}, { protoPayload: null }, { protoPayload: {} }])('acknowledges %j and records nothing', async (json) => {
    await expect(send(json)).resolves.toBeUndefined();
    expect(ids()).toEqual([]);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('acknowledges a message whose data is no JSON, and an event without a message', async () => {
    const message = { messageId: 'm1', get json(): unknown { throw new Error(`bad ${MEMBER}`); } };
    await expect(handleAuditMessage({ data: { message } })).resolves.toBeUndefined();
    await expect(handleAuditMessage({} as never)).resolves.toBeUndefined();
    expect(logged()).not.toContain(MEMBER);
  });

  it('ignores an entry of another project or an unknown method, logging the method only', async () => {
    await send(keyCreated({ logName: 'projects/other/logs/x' }));
    await send(entry({ serviceName: 'x.googleapis.com', methodName: 'x.Unknown' }));
    expect(ids()).toEqual([]);
    expect(logged()).toContain('x.Unknown');
    expect(logged()).not.toContain(ADMIN);
  });

  it('logs a classifier failure with its code only', async () => {
    classifier.error = Object.assign(new Error(`secret ${ADMIN}`), { code: 'E_X' });
    await send(keyCreated());
    expect(logged()).toContain('E_X');
    expect(logged()).not.toContain(ADMIN);
    expect(raised()).toEqual([]);
  });

  it('swallows a failing Firestore and a failing raise', async () => {
    raiseMock.raise.mockRejectedValue(Object.assign(new Error(`boom ${ADMIN}`), { code: 14 }));
    await expect(send(keyCreated())).resolves.toBeUndefined();
    dbRef.current = { collection: () => { throw new Error(`down ${ADMIN}`); } };
    await expect(send(keyCreated())).resolves.toBeUndefined();
    expect(logged()).toContain('(14)');
    expect(logged()).not.toContain(ADMIN);
  });
});

describe('securityAudit: own service account', () => {
  it('skips our own secret read and account change', async () => {
    await send(secretRead(RUNTIME));
    await send(accountInfo({ localId: 'u1', password: 'x' }, RUNTIME));
    expect(ids()).toEqual([]);
    expect(raised()).toEqual([]);
  });

  it('asks the metadata server once per instance without the override', async () => {
    vi.stubEnv('SECURITY_RUNTIME_SA', '');
    fetchMock.mockResolvedValue(new Response(`${RUNTIME}\n`));
    await send(secretRead(RUNTIME));
    await send(secretRead(RUNTIME));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ headers: { 'Metadata-Flavor': 'Google' } });
    expect(raised()).toEqual([]);
    await send(keyCreated());
    expect(options()[0]).toEqual({ autoLock: true });
  });

  it.each([
    ['unreachable', () => Promise.reject(new Error('down'))],
    ['an error answer', () => Promise.resolve(new Response('a@b.ch', { status: 500 }))],
    ['no account', () => Promise.resolve(new Response('<html>'))],
  ])('unresolved (%s): raises without autoLock, only logs secret and credential findings, asks again', async (_n, answer) => {
    vi.stubEnv('SECURITY_RUNTIME_SA', '');
    fetchMock.mockImplementation(answer);
    await send(secretRead(ADMIN));
    await send(accountInfo({ localId: 'u1', password: 'x' }, ADMIN));
    expect(ids()).toEqual([]);
    expect(raised()).toEqual([]);
    expect(logged()).not.toContain(ADMIN);
    await send(keyCreated());
    expect(raised()).toHaveLength(1);
    expect(options()[0]).toEqual({ autoLock: false });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('securityAudit: credential changes', () => {
  it('a client password change reaches credentialChanged with the uid of the request, once', async () => {
    await send(accountInfo({ localId: 'u1', password: '[REDACTED]' }));
    await send(accountInfo({ localId: 'u1', password: '[REDACTED]' }), 'm2');
    expect(ids()).toEqual([`audit_${hash16('ins-1')}`]);
    expect(activity()).toMatchObject({
      type: 'credentialChange', uid: 'u1', personKey: 'p1', tenants: ['scs'], at: '2026-12-18T11:50:00.123Z', ip: IP, country: 'CH',
      details: { kind: 'password', source: 'audit' },
    });
    expect(activity().details['by']).toBeUndefined();
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({ type: 'credentialChanged', subject: 'u1' });
    expect(options()[0]?.autoLock).toBeFalsy();
  });

  it('resolves a missing uid through the principal email', async () => {
    auth.byEmail.mockResolvedValue({ uid: 'u1' });
    await send(accountInfo({ email: 'new@example.ch' }, MEMBER));
    expect(auth.byEmail).toHaveBeenCalledWith(MEMBER);
    expect(activity()).toMatchObject({ uid: 'u1', details: { kind: 'email' } });
    expect(activity().details['by']).toBeUndefined();
    expect(raised()).toHaveLength(1);
  });

  it('records an unresolvable change without a uid and does not score it', async () => {
    await send(accountInfo({ password: 'x' }, MEMBER));
    await send(accountInfo({ password: 'x' }, MEMBER), 'm2');
    expect(ids()).toHaveLength(1);
    expect(activity()).toMatchObject({ type: 'credentialChange', uid: '', tenants: ['system'], details: { kind: 'password', principal: MEMBER } });
    expect(raised()).toEqual([]);
    expect(logged()).not.toContain(MEMBER);
  });

  it('a change by somebody else names them and keeps their network off the owner', async () => {
    auth.byEmail.mockResolvedValue({ uid: 'admin1' });
    await send(accountInfo({ localId: 'u1', password: 'x' }, ADMIN));
    expect(activity()).toMatchObject({ uid: 'u1', ip: '', country: '', details: { by: 'admin1' } });
  });

  it('an email change under the old, now unknown address is the owner\'s own', async () => {
    await send(accountInfo({ localId: 'u1', email: 'new@example.ch' }, MEMBER));
    expect(activity()).toMatchObject({ uid: 'u1', ip: IP, details: { kind: 'email' } });
    expect(activity().details['by']).toBeUndefined();
  });

  describe('already recorded by a server path', () => {
    const other = 'other-fn@proj-test.iam.gserviceaccount.com';
    const serverRow = (over: Entry = {}) => db.seed(`${SecurityActivityCollection}/srv`, {
      type: 'credentialChange', uid: 'u1', at: '2026-12-18T11:49:58.000Z', functionName: 'setPassword', details: { kind: 'password', by: 'admin1' }, ...over,
    });
    const auditRow = () => activity(`audit_${hash16('ins-1')}`);

    it('a service account change is recorded, not raised again', async () => {
      serverRow();
      await send(accountInfo({ localId: 'u1', password: 'x' }, other));
      expect(auditRow()).toMatchObject({ uid: 'u1', details: { duplicateOf: 'srv' } });
      expect(raised()).toEqual([]);
    });

    it('another kind, or an older change, still raises', async () => {
      serverRow({ details: { kind: 'loginId' } });
      await send(accountInfo({ localId: 'u1', password: 'x' }, other));
      serverRow({ at: '2026-12-18T11:40:00.000Z' });
      await send({ ...accountInfo({ localId: 'u1', password: 'x' }, other), insertId: 'ins-2' });
      expect(raised()).toHaveLength(2);
    });

    it('a change by a person is never taken for a duplicate', async () => {
      serverRow();
      await send(accountInfo({ localId: 'u1', password: 'x' }));
      expect(raised()).toHaveLength(1);
    });
  });
});
