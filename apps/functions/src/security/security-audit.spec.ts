import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as EventUtil from '@okr/security-event-util';
import { AppConfigCollection, SecurityActivityCollection, SecurityCountersCollection, UserCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { FakeFirestore } from './testing/firestore-fake';
import type { RaiseEventInput } from './events';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
  FieldValue: (await import('./testing/firestore-fake')).FakeFieldValue,
}));

const auth = vi.hoisted(() => ({ byEmail: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUserByEmail: auth.byEmail }) }));

const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', async (importOriginal) => ({ ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: log }));

const geoMock = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('./geo', () => ({ EMPTY_GEO: { country: '', asn: 0, asnOrg: '' }, geoLookup: geoMock.lookup }));

const recordMock = vi.hoisted(() => ({ fail: false }));
vi.mock('./activity', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./activity')>();
  return {
    ...actual,
    recordActivity: (...args: Parameters<typeof actual.recordActivity>) =>
      recordMock.fail ? Promise.reject(new Error('down ops@example.ch')) : actual.recordActivity(...args),
  };
});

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
  recordMock.fail = false;
  geoMock.lookup.mockReset().mockResolvedValue({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' });
  raiseMock.raise.mockReset().mockResolvedValue(undefined);
  auth.byEmail.mockReset().mockRejectedValue(Object.assign(new Error('none'), { code: 'auth/user-not-found' }));
  for (const f of Object.values(log)) f.mockReset();
  db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', roles: { registered: true } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** Sends while every raise fails: runs the whole 30 s of attempts on a fake clock. */
async function sendFailing(...args: Parameters<typeof send>): Promise<void> {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const done = send(...args);
  await vi.advanceTimersByTimeAsync(30_000);
  await done;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
}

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
      type: 'ransomware', tenants: [], subject: `iamChange:${ADMIN}:projects/-/serviceAccounts/123`, rules: ['iamChange'], score: 90,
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

  it('raises without autoLock while the window is unknown', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const real = db;
    dbRef.current = { collection: (name: string) => name === SecurityCountersCollection
      ? { doc: () => ({ get: () => new Promise(() => undefined) }) } : real.collection(name) };
    const done = send(keyCreated());
    await vi.advanceTimersByTimeAsync(9_000);
    expect(raised()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_100);
    await done;
    expect(raised()).toHaveLength(1);
    expect(options()[0]).toEqual({ autoLock: false });
    expect(activity().details['window']).toBe('unknown');
  });

  it('names the method in the subject when the entry has neither principal nor resource', async () => {
    await send(entry({ serviceName: 'iam.googleapis.com', methodName: 'google.iam.admin.v1.CreateServiceAccountKey', authenticationInfo: {} }));
    expect(raised()[0].subject).toBe('iamChange:google.iam.admin.v1.CreateServiceAccountKey');
  });

  it.each([
    ['google.firestore.admin.v1.FirestoreAdmin.ExportDocuments', 'exfiltration', 'export'],
    ['google.firestore.admin.v1.FirestoreAdmin.BulkDeleteDocuments', 'massWipe', 'bulkDelete'],
  ])('%s: the signal is the rule, the classifier\'s own goes under detail', async (methodName, rule, detail) => {
    await send(entry({ serviceName: 'firestore.googleapis.com', methodName, resourceName: 'db' }));
    expect(activity().details).toMatchObject({ signal: rule, detail });
    expect(raised()[0].fields.details).toMatchObject({ signal: rule, detail });
  });

  it('clips every value of the finding', async () => {
    await send(keyCreated({ insertId: 'i'.repeat(5000), operation: { id: 'o'.repeat(5000) } }));
    const values = Object.values(activity().details);
    expect(values.length).toBeGreaterThan(5);
    expect(Math.max(...values.map((v) => v.length))).toBe(512);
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

  const grant = (over: Entry) => entry({ serviceName: 'cloudresourcemanager.googleapis.com', methodName: 'SetIamPolicy', resourceName: 'projects/proj-test', ...over });
  const added = { serviceData: { policyDelta: { bindingDeltas: [{ action: 'ADD', role: 'roles/editor', member: 'user:x@example.org' }] } } };

  it.each<[string, Entry, boolean]>([
    ['a project policy with its delta', grant(added), true],
    ['a project policy without a delta', grant({}), false],
    ['a service account', grant({ serviceName: 'iam.googleapis.com', methodName: 'google.iam.admin.v1.SetIAMPolicy', resourceName: 'projects/-/serviceAccounts/1' }), false],
    ['a bucket', grant({ serviceName: 'storage.googleapis.com', methodName: 'storage.setIamPermissions', resourceName: 'projects/_/buckets/b' }), false],
    ['a secret', grant({
      serviceName: 'secretmanager.googleapis.com', methodName: 'google.cloud.secretmanager.v1.SecretManagerService.SetIamPolicy', resourceName: 'projects/1/secrets/S',
    }), false],
  ])('an IAM change of %s raises, lock %s', async (_n, e, autoLock) => {
    await send(e);
    expect(raised()[0]).toMatchObject({ type: 'ransomware', rules: ['iamChange'], score: 90 });
    expect(options()[0]).toEqual({ autoLock });
  });

  it('App Check changed: raises outside a window, never locks, and is an activity only inside one', async () => {
    const e = (insertId: string) => entry({
      serviceName: 'firebaseappcheck.googleapis.com', methodName: 'google.firebase.appcheck.v1.ConfigService.UpdateService', resourceName: 'projects/1/services/firestore.googleapis.com',
    }, { insertId });
    await send(e('a'));
    expect(raised()[0]).toMatchObject({ type: 'infraChange', rules: ['appCheckChange'], fields: { details: { enforcement: 'unknown' } } });
    expect(options()[0]).toEqual({ autoLock: false });
    openWindow('2026-12-18T11:45:00.000Z', '2026-12-18T11:55:00.000Z');
    await send(e('b'));
    expect(raised()).toHaveLength(1);
    expect(ids()).toHaveLength(2);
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

describe('securityAudit: heartbeat', () => {
  const HEALTH = `${SecurityCountersCollection}/health`;
  const read = (principal: string, object: string, methodName = 'storage.objects.get') => entry({
    serviceName: 'storage.googleapis.com', methodName, resourceName: `projects/_/buckets/decoy${object}`, authenticationInfo: { principalEmail: principal },
  });
  beforeEach(() => vi.stubEnv('SECURITY_CANARY_BUCKET', 'decoy'));

  it('notes when it saw the read of the sweep, and records nothing else', async () => {
    db.seed(HEALTH, { sweepAt: 'x' });
    await send(read(RUNTIME, '/objects/heartbeat'));
    expect(db.dump(HEALTH)).toEqual({ sweepAt: 'x', auditAt: NOW.toISOString() });
    expect(ids()).toEqual([]);
    expect(raised()).toEqual([]);
  });

  it.each([
    ['another object by our own account', RUNTIME, '/objects/decoy.pdf', 'storage.objects.get', false],
    ['a listing by our own account', RUNTIME, '', 'storage.objects.list', false],
    ['the heartbeat object by somebody else', ADMIN, '/objects/heartbeat', 'storage.objects.get', true],
  ])('%s raises W9, lock %s', async (_n, principal, object, method, autoLock) => {
    await send(read(principal, object, method));
    expect(raised()[0]).toMatchObject({ rules: ['canary'], score: 100 });
    expect(options()[0]).toEqual({ autoLock });
    expect(db.dump(HEALTH)).toBeUndefined();
  });

  it('own account unknown: the heartbeat raises nothing', async () => {
    vi.stubEnv('SECURITY_RUNTIME_SA', '');
    await send(read(RUNTIME, '/objects/heartbeat'));
    expect(raised()).toEqual([]);
    await send(read(RUNTIME, '/objects/decoy.pdf'));
    expect(raised()).toHaveLength(1);
  });
});

describe('securityAudit: operator account disabled or deleted', () => {
  const gone = (request: Entry, method = 'DeleteAccount') => entry({
    serviceName: 'identitytoolkit.googleapis.com', methodName: `google.cloud.identitytoolkit.v1.AccountManagementService.${method}`, resourceName: 'projects/proj-test', request,
  });
  beforeEach(() => db.seed(`${UserCollection}/op1`, { tenants: ['bka'], personKey: 'pOp', roles: { admin: true } }));

  it('raises credentialChanged for an operator, once, without the lock', async () => {
    await send(gone({ localIds: ['u1', 'op1'] }, 'BatchDeleteAccounts'));
    await send(gone({ localIds: ['u1', 'op1'] }, 'BatchDeleteAccounts'), 'm2');
    expect(raised()).toHaveLength(1);
    expect(raised()[0]).toMatchObject({
      type: 'credentialChanged', subject: 'operatorAccountOff:op1', rules: ['operatorAccountOff'], score: 90, fields: { uid: 'op1', personKey: 'pOp', details: { principal: ADMIN } },
    });
    expect(options()[0]).toEqual({ autoLock: false });
    expect(activity()).toMatchObject({ type: 'accountOff', uid: 'op1' });
    expect(logged()).not.toContain('op1');
  });

  it.each([
    ['a member', gone({ localId: 'u1' })], ['an entry that names nobody', gone({})],
    ['a disabled member', gone({ localId: 'u1', disableUser: true }, 'SetAccountInfo')],
  ])('%s: records and raises nothing', async (_n, e) => {
    await send(e);
    expect(ids()).toEqual([]);
    expect(raised()).toEqual([]);
  });

  it('a raise that failed for good is done by a redelivery', async () => {
    raiseMock.raise.mockRejectedValue(new Error('down'));
    await sendFailing(gone({ localId: 'op1' }));
    raiseMock.raise.mockReset().mockResolvedValue(undefined);
    await send(gone({ localId: 'op1' }), 'm2');
    expect(raised()).toHaveLength(1);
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

  it('ignores an entry of another project or an unknown method without a log line', async () => {
    await send(keyCreated({ logName: 'projects/other/logs/x' }));
    await send(entry({ serviceName: 'x.googleapis.com', methodName: 'x.Unknown' }));
    expect(ids()).toEqual([]);
    expect(logged()).toBe('[[],[],[]]');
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
    await expect(sendFailing(keyCreated())).resolves.toBeUndefined();
    dbRef.current = { collection: () => { throw new Error(`down ${ADMIN}`); } };
    await expect(sendFailing(keyCreated())).resolves.toBeUndefined();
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

  describe('whose change it is', () => {
    const other = 'other-fn@proj-test.iam.gserviceaccount.com';

    it('an email change by a principal without a login is not the owner\'s own', async () => {
      await send(accountInfo({ localId: 'u1', email: 'new@example.ch' }, MEMBER));
      expect(activity()).toMatchObject({ uid: 'u1', ip: '', country: '', details: { kind: 'email', by: 'unresolved', principal: MEMBER } });
      expect(raised()[0].fields).toMatchObject({ ip: '', details: { by: 'unresolved', principal: MEMBER } });
    });

    it('an email change under the login address still stored for the account is the owner\'s own', async () => {
      db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', loginEmail: 'Anna@Example.ch' });
      await send(accountInfo({ localId: 'u1', email: 'new@example.ch' }, MEMBER));
      expect(activity()).toMatchObject({ uid: 'u1', ip: IP, country: 'CH' });
      expect(activity().details['by']).toBeUndefined();
    });

    it('the stored login address proves nothing for a password change alone', async () => {
      db.seed(`${UserCollection}/u1`, { tenants: ['scs'], personKey: 'p1', loginEmail: MEMBER });
      await send(accountInfo({ localId: 'u1', password: 'x' }, MEMBER));
      expect(activity()).toMatchObject({ ip: '', details: { by: 'unresolved' } });
    });

    it('a failed lookup keeps the network and the full checks, and says so', async () => {
      auth.byEmail.mockRejectedValue(Object.assign(new Error(`down ${MEMBER}`), { code: 'auth/internal-error' }));
      db.seed(`${AppConfigCollection}/scs`, { security: { allowedCountries: ['DE'] } });
      await send(accountInfo({ localId: 'u1', password: 'x' }, MEMBER));
      expect(activity()).toMatchObject({ ip: IP, country: 'CH', details: { principalLookup: 'failed', principal: MEMBER } });
      expect(activity().details['by']).toBeUndefined();
      expect(raised()[0]).toMatchObject({ rules: ['credForeign'] });
      expect(logged()).not.toContain(MEMBER);
    });

    it('keeps principal, method, resource and every kind on the activity and the event', async () => {
      auth.byEmail.mockResolvedValue({ uid: 'admin1' });
      await send(accountInfo({ localId: 'u1', password: 'x', email: 'new@example.ch' }, ADMIN));
      const details = {
        kind: 'password,email', by: 'admin1', principal: ADMIN, source: 'audit', resource: 'projects/proj-test',
        method: 'google.cloud.identitytoolkit.v1.AccountManagementService.SetAccountInfo',
      };
      expect(activity().details).toEqual(details);
      expect(raised()[0].fields.details).toEqual(details);
    });

    it('a change by another service account right after a server record raises', async () => {
      db.seed(`${SecurityActivityCollection}/srv`, {
        type: 'credentialChange', uid: 'u1', at: '2026-12-18T11:49:58.000Z', functionName: 'setPassword', details: { kind: 'password', by: 'admin1' },
      });
      await send(accountInfo({ localId: 'u1', password: 'x' }, other));
      expect(activity(`audit_${hash16('ins-1')}`)).toMatchObject({ ip: '', details: { by: 'unresolved', principal: other } });
      expect(raised()).toHaveLength(1);
      expect(auth.byEmail).not.toHaveBeenCalled();
    });

    it.each([
      ['x@evilgserviceaccount.com', true], ['x@gserviceaccount.com.evil.ch', true], [MEMBER, true],
      ['1234-compute@developer.gserviceaccount.com', false], ['x@gserviceaccount.com', false],
    ])('%s is looked up as a person: %s', async (principal, person) => {
      await send(accountInfo({ localId: 'u1', password: 'x' }, principal));
      expect(auth.byEmail).toHaveBeenCalledTimes(person ? 1 : 0);
    });
  });

  it('waits for a slow geo lookup', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    geoMock.lookup.mockImplementation(() => new Promise((done) => { setTimeout(() => done({ country: 'CH', asn: 3303, asnOrg: 'Swisscom' }), 4000); }));
    const done = send(accountInfo({ localId: 'u1', password: 'x' }));
    await vi.advanceTimersByTimeAsync(4100);
    await done;
    expect(activity()).toMatchObject({ country: 'CH' });
    expect(raised()).toHaveLength(1);
  });
});

describe('securityAudit: no alarm is lost', () => {
  const down = () => Object.assign(new Error(`boom ${ADMIN}`), { code: 14 });
  const KEY = `audit_${hash16('ins-1')}`;

  it.each([
    ['a finding', () => keyCreated()],
    ['a credential change', () => accountInfo({ localId: 'u1', password: 'x' })],
  ])('%s: a raise that fails once is tried again', async (_n, make) => {
    raiseMock.raise.mockRejectedValueOnce(down());
    await send(make());
    expect(raised()).toHaveLength(2);
    expect(activity().details['raiseFailed']).toBeUndefined();
    expect(log.error).not.toHaveBeenCalled();
  });

  it.each([
    ['a finding', () => keyCreated(), 'true'],
    ['a credential change', () => accountInfo({ localId: 'u1', password: 'x' }), 'false'],
  ])('%s: a raise that fails for good marks the activity, a redelivery raises and clears the mark', async (_n, make, autoLock) => {
    raiseMock.raise.mockRejectedValue(down());
    await sendFailing(make());
    expect(raised().length).toBeGreaterThan(3);
    expect(activity().details).toMatchObject({ raiseFailed: 'true', autoLock });
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.error.mock.calls)).toContain('(14)');
    expect(logged()).not.toContain(ADMIN);

    raiseMock.raise.mockReset().mockResolvedValue(undefined);
    await send(make(), 'm2');
    expect(ids()).toEqual([KEY]);
    expect(raised()).toHaveLength(1);
    expect(raised()[0].activityKey).toBe(KEY);
    expect(activity().details['raiseFailed']).toBeUndefined();
    expect(activity().details['autoLock']).toBeUndefined();

    await send(make(), 'm3');
    expect(raised()).toHaveLength(1);
  });

  it('a raise that hangs marks the activity before the budget ends', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    raiseMock.raise.mockReturnValue(new Promise(() => undefined));
    const done = send(keyCreated());
    await vi.advanceTimersByTimeAsync(29_000);
    await done;
    expect(activity().details['raiseFailed']).toBe('true');
    expect(JSON.stringify(log.error.mock.calls)).toContain('(timeout)');
  });

  it('starts no further raise once the activity is marked', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    // the first attempt fails just before the deadline (27 s), so the pause after it runs past the mark
    raiseMock.raise.mockImplementation(() => new Promise((_done, fail) => { setTimeout(() => fail(down()), 26_900); }));
    const done = send(keyCreated());
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(activity().details['raiseFailed']).toBe('true');
    expect(raised()).toHaveLength(1);
  });

  describe('a redelivery whose mark cannot be read', () => {
    const unreadable = () => {
      const real = db;
      dbRef.current = { collection: (name: string) => name !== SecurityActivityCollection ? real.collection(name) : {
        doc: (id: string) => {
          const ref = real.collection(name).doc(id);
          return { get: () => Promise.reject(down()), create: (d: Entry) => ref.create(d), update: (d: Entry) => ref.update(d) };
        },
      } };
    };

    it('raises the finding and clears a mark', async () => {
      raiseMock.raise.mockRejectedValue(down());
      await sendFailing(keyCreated());
      raiseMock.raise.mockReset().mockResolvedValue(undefined);
      unreadable();
      await send(keyCreated(), 'm2');
      expect(raised()).toHaveLength(1);
      expect(activity().details['raiseFailed']).toBeUndefined();
      expect(logged()).not.toContain(ADMIN);
    });

    it('leaves a C finding inside a window an activity only', async () => {
      openWindow('2026-12-18T11:45:00.000Z', '2026-12-18T11:55:00.000Z');
      await send(rulesRelease());
      unreadable();
      await send(rulesRelease(), 'm2');
      expect(raised()).toEqual([]);
    });
  });

  it.each([
    ['a finding', () => keyCreated()],
    ['a credential change', () => accountInfo({ localId: 'u1', password: 'x' })],
  ])('%s: a failed activity write still raises', async (_n, make) => {
    recordMock.fail = true;
    await send(make());
    expect(ids()).toEqual([]);
    expect(raised()).toHaveLength(1);
    expect(raised()[0].activityKey).toBe(KEY);
    expect(logged()).not.toContain(ADMIN);
  });
});
