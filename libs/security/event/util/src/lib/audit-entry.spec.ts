import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AuditContext, classifyAuditEntry } from './audit-entry';

const RUNTIME = 'functions-runtime@proj-test.iam.gserviceaccount.com';
const ctx: AuditContext = {
  runtimeSa: RUNTIME, trustedExporters: ['backup@proj-test.iam.gserviceaccount.com'], canaryBucket: 'canary-bucket-test', projectId: 'proj-test',
};

const fx = (name: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', `audit-${name}.json`), 'utf8')) as Record<string, any>;

interface Opts { service?: string; principal?: string; request?: unknown; serviceData?: unknown; metadata?: unknown; resource?: string; status?: unknown; operation?: unknown; logName?: string }
function entry(method: string, o: Opts = {}): Record<string, unknown> {
  return {
    logName: o.logName ?? 'projects/proj-test/logs/cloudaudit.googleapis.com%2Factivity',
    protoPayload: {
      serviceName: o.service ?? '', methodName: method, resourceName: o.resource ?? 'projects/proj-test',
      authenticationInfo: o.principal === '' ? {} : { principalEmail: o.principal ?? 'ops@example.org' },
      request: o.request, serviceData: o.serviceData, metadata: o.metadata, status: o.status ?? {},
    },
    operation: o.operation,
  };
}
const rule = (e: unknown) => classifyAuditEntry(e, ctx)?.rule ?? null;
const delta = (action: string, role: string, member: string) => ({ policyDelta: { bindingDeltas: [{ action, role, member }] } });

describe('classifyAuditEntry: robustness', () => {
  it.each([null, undefined, {}, 'text', 42, [], { protoPayload: null }, { protoPayload: {} }, { protoPayload: { methodName: 5 } }, { protoPayload: { methodName: 'Unknown.Method' } }])(
    'returns null for %j', (e) => expect(classifyAuditEntry(e, ctx)).toBeNull());

  it('ignores an entry of another project, by log name and by resource label', () => {
    const e = fx('firestore-export');
    expect(rule(e)).toBe('exfiltration');
    expect(rule({ ...e, logName: 'projects/other-project/logs/cloudaudit.googleapis.com%2Factivity' })).toBeNull();
    expect(rule({ ...e, logName: undefined, resource: { labels: { project_id: 'other-project' } } })).toBeNull();
  });

  it('never throws on hostile shapes', () => {
    const cyc: Record<string, unknown> = { a: 1 };
    cyc['self'] = cyc;
    const hostile = [
      entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: { policyDelta: { bindingDeltas: [null, 5, 'x', { action: 7 }] } } }),
      entry('storage.buckets.update', { request: cyc }),
      entry('google.firestore.admin.v1.FirestoreAdmin.UpdateDatabase', { service: 'firestore.googleapis.com', request: cyc }),
      { protoPayload: { methodName: 'SetIamPolicy', authenticationInfo: 'x', requestMetadata: 3, serviceData: [] } },
    ];
    for (const h of hostile) expect(() => classifyAuditEntry(h, ctx)).not.toThrow();
    expect(() => classifyAuditEntry(entry('x'), { ...ctx, trustedExporters: undefined as unknown as string[] })).not.toThrow();
  });

  it('counts only the start of a long-running operation and skips failed calls', () => {
    expect(rule(entry('google.cloud.functions.v2.FunctionService.UpdateFunction', { operation: { first: true } }))).toBe('functionDeploy');
    expect(rule(entry('google.cloud.functions.v2.FunctionService.UpdateFunction', { operation: { last: true } }))).toBeNull();
    expect(rule(entry('google.cloud.functions.v2.FunctionService.UpdateFunction', { status: { code: 7, message: 'denied' } }))).toBeNull();
  });

  it('carries insertId, operation id and a clipped detail map of strings', () => {
    const f = classifyAuditEntry(fx('firestore-export'), ctx);
    expect(f).toMatchObject({ rule: 'exfiltration', principal: 'intruder@example.org', resource: 'projects/proj-test/databases/(default)' });
    expect(f?.method).toBe('google.firestore.admin.v1.FirestoreAdmin.ExportDocuments');
    expect(f?.details).toMatchObject({ insertId: 'ins-1', operationId: 'operations/op-1' });
    expect(Object.values(f?.details ?? {}).every((v) => typeof v === 'string')).toBe(true);
  });
});

describe('W6 exfiltration', () => {
  it('flags an export by an unknown principal and not by a trusted one (case-insensitive)', () => {
    const e = fx('firestore-export');
    expect(rule(e)).toBe('exfiltration');
    e.protoPayload.authenticationInfo.principalEmail = 'Backup@proj-test.iam.gserviceaccount.com';
    expect(rule(e)).toBeNull();
  });
});

describe('W4 recoveryTampering', () => {
  const fs = { service: 'firestore.googleapis.com' };
  const base = 'google.firestore.admin.v1.FirestoreAdmin.';

  it.each(['DeleteBackup', 'DeleteBackupSchedule', 'DeleteDatabase'])('%s', (m) => expect(rule(entry(base + m, fs))).toBe('recoveryTampering'));

  it('UpdateDatabase: point-in-time recovery or delete protection switched off, by value or by field mask alone', () => {
    expect(rule(fx('update-database-pitr-off'))).toBe('recoveryTampering');
    const upd = (request: unknown) => entry(base + 'UpdateDatabase', { ...fs, request });
    expect(rule(upd({ database: { deleteProtectionState: 'DELETE_PROTECTION_DISABLED' } }))).toBe('recoveryTampering');
    expect(rule(upd({ updateMask: { paths: ['delete_protection_state'] } }))).toBe('recoveryTampering');
    expect(rule(upd({ updateMask: 'pointInTimeRecoveryEnablement' }))).toBe('recoveryTampering');
    expect(rule(upd({ database: { pointInTimeRecoveryEnablement: 'POINT_IN_TIME_RECOVERY_ENABLED' }, updateMask: { paths: ['point_in_time_recovery_enablement'] } }))).toBeNull();
    expect(rule(upd({ database: { deleteProtectionState: 'DELETE_PROTECTION_ENABLED' } }))).toBeNull();
    expect(rule(upd({ updateMask: { paths: ['labels'] } }))).toBeNull();
  });

  it('storage.buckets.update: soft delete, versioning, retention or lifecycle weakened', () => {
    const upd = (request: unknown, method = 'storage.buckets.update') => entry(method, { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b1', request });
    expect(rule(upd({ softDeletePolicy: { retentionDurationSeconds: '0' } }))).toBe('recoveryTampering');
    expect(rule(upd({ versioning: { enabled: false } }, 'storage.buckets.patch'))).toBe('recoveryTampering');
    expect(rule(upd({ retentionPolicy: null }))).toBe('recoveryTampering');
    expect(rule(upd({ lifecycle: { rule: [{ action: { type: 'Delete' }, condition: { age: 0 } }] } }))).toBe('recoveryTampering');
    expect(rule(upd({ updateMask: 'softDeletePolicy' }))).toBe('recoveryTampering');
    expect(rule(upd({ '@type': 'type.googleapis.com/x' }))).toBe('recoveryTampering'); // the log shows nothing: judged conservatively
    expect(rule(upd({ versioning: { enabled: true } }))).toBeNull();
    expect(rule(upd({ softDeletePolicy: { retentionDurationSeconds: '604800' } }))).toBeNull();
    expect(rule(upd({ labels: { env: 'prod' } }))).toBeNull();
    expect(rule(entry('storage.buckets.delete', { service: 'storage.googleapis.com' }))).toBe('recoveryTampering');
  });

  it('log sink deleted or disabled', () => {
    const lg = { service: 'logging.googleapis.com' };
    expect(rule(entry('google.logging.v2.ConfigServiceV2.DeleteSink', lg))).toBe('recoveryTampering');
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { sink: { name: 's', disabled: true }, updateMask: 'disabled' } }))).toBe('recoveryTampering');
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { updateMask: 'disabled' } }))).toBe('recoveryTampering');
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { sink: { disabled: false }, updateMask: 'disabled' } }))).toBeNull();
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { sink: { description: 'x' }, updateMask: 'description' } }))).toBeNull();
  });

  it('SetIamPolicy that changes auditConfigs, from the legacy serviceData or from metadata', () => {
    expect(rule(fx('setiam-auditconfig'))).toBe('recoveryTampering');
    const e = entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', metadata: { policyDelta: { auditConfigDeltas: [{ action: 'REMOVE' }], bindingDeltas: [{ action: 'ADD', role: 'roles/editor', member: 'user:a@example.org' }] } } });
    const f = classifyAuditEntry(e, ctx);
    expect(f?.rule).toBe('recoveryTampering');
    expect(f?.details['alsoIamChange']).toBe('true');
  });
});

describe('W5 iamChange', () => {
  const iam = { service: 'iam.googleapis.com' };

  it('service account keys and accounts', () => {
    expect(rule(entry('google.iam.admin.v1.CreateServiceAccountKey', iam))).toBe('iamChange');
    expect(rule(entry('google.iam.admin.v1.UploadServiceAccountKey', iam))).toBe('iamChange');
    expect(rule(entry('google.iam.admin.v1.CreateServiceAccount', iam))).toBe('iamChange');
    expect(rule(entry('google.iam.admin.v1.CreateServiceAccountKey'))).toBe('iamChange'); // no serviceName
  });

  it('project policy: owner, editor or any new member; removal and no-change are not', () => {
    const f = classifyAuditEntry(fx('setiam-project'), ctx);
    expect(f).toMatchObject({ rule: 'iamChange' });
    expect(f?.details).toMatchObject({ scope: 'project', role: 'roles/editor', member: 'user:new-member@example.org' });
    const p = (d: unknown) => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: d });
    expect(rule(p(delta('ADD', 'roles/owner', 'user:a@example.org')))).toBe('iamChange');
    expect(rule(p(delta('ADD', 'roles/viewer', 'user:a@example.org')))).toBe('iamChange');
    expect(rule(p(delta('REMOVE', 'roles/editor', 'user:a@example.org')))).toBeNull();
    expect(rule(p({ policyDelta: {} }))).toBe('iamChange'); // no delta shown: judged conservatively
  });

  it('a normal function deploy grants the invoker role on its own resource: not a change', () => {
    expect(rule(fx('setiam-run-invoker'))).toBeNull();
    const fn = (d: unknown, service = 'cloudfunctions.googleapis.com', resource = 'projects/proj-test/locations/europe-west6/functions/f') =>
      entry('google.cloud.functions.v1.CloudFunctionsService.SetIamPolicy', { service, resource, serviceData: d });
    expect(rule(fn(delta('ADD', 'roles/cloudfunctions.invoker', 'allUsers')))).toBeNull();
    expect(rule(fn(delta('ADD', 'roles/run.invoker', 'serviceAccount:x@proj-test.iam.gserviceaccount.com')))).toBeNull();
    const bucket = (d: unknown) => entry('storage.setIamPermissions', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/gcf-sources-test', serviceData: d });
    expect(rule(bucket(delta('ADD', 'roles/storage.objectViewer', 'serviceAccount:x@proj-test.iam.gserviceaccount.com')))).toBeNull();
    expect(rule(bucket({ policyDelta: {} }))).toBeNull();
  });

  it('on a single resource a privileged role, or a non-invoker role for the public, still is a change', () => {
    const run = (d: unknown) => entry('google.cloud.run.v2.Services.SetIamPolicy', { service: 'run.googleapis.com', resource: 'projects/proj-test/locations/l/services/s', serviceData: d });
    expect(rule(run(delta('ADD', 'roles/run.admin', 'user:a@example.org')))).toBe('iamChange');
    expect(rule(run(delta('ADD', 'roles/editor', 'user:a@example.org')))).toBe('iamChange');
    const bucket = (d: unknown) => entry('storage.setIamPermissions', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b', serviceData: d });
    expect(rule(bucket(delta('ADD', 'roles/storage.objectViewer', 'allUsers')))).toBe('iamChange');
    expect(rule(bucket(delta('ADD', 'roles/storage.objectAdmin', 'allAuthenticatedUsers')))).toBe('iamChange');
  });

  it('a policy on a service account', () => {
    const e = entry('google.iam.admin.v1.SetIAMPolicy', { service: 'iam.googleapis.com', resource: 'projects/proj-test/serviceAccounts/sa@proj-test.iam.gserviceaccount.com', serviceData: delta('ADD', 'roles/iam.serviceAccountTokenCreator', 'user:a@example.org') });
    expect(classifyAuditEntry(e, ctx)?.details['scope']).toBe('serviceAccount');
  });
});

describe('W9 canary', () => {
  it('flags a read of the canary bucket and not of any other bucket', () => {
    expect(rule(fx('storage-canary-get'))).toBe('canary');
    const other = fx('storage-canary-get');
    other.protoPayload.resourceName = 'projects/_/buckets/some-other-bucket/objects/photo.jpg';
    expect(rule(other)).toBeNull();
    const list = entry('storage.objects.list', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/canary-bucket-test', logName: 'projects/proj-test/logs/cloudaudit.googleapis.com%2Fdata_access' });
    expect(rule(list)).toBe('canary');
  });

  it('is not raised by our own runtime account, and honours a list of decoy objects', () => {
    const e = fx('storage-canary-get');
    expect(classifyAuditEntry(e, { ...ctx, canaryObjects: ['decoy/plan.pdf'] })?.rule).toBe('canary');
    expect(classifyAuditEntry(e, { ...ctx, canaryObjects: ['other.pdf'] })).toBeNull();
    expect(classifyAuditEntry(e, { ...ctx, canaryBucket: '' })).toBeNull();
    e.protoPayload.authenticationInfo.principalEmail = RUNTIME;
    expect(rule(e)).toBeNull();
  });

  it('still counts a denied read of a decoy', () => {
    const e = fx('storage-canary-get');
    e.protoPayload.status = { code: 7 };
    expect(rule(e)).toBe('canary');
  });
});

describe('C1-C3 infraChange', () => {
  it('C1: a rules release', () => {
    expect(rule(fx('update-release-rules'))).toBe('rulesRelease');
    expect(rule(entry('google.firebase.rules.v1.FirebaseRulesService.CreateRelease', { service: 'firebaserules.googleapis.com' }))).toBe('rulesRelease');
    expect(rule(entry('google.firebase.rules.v1.FirebaseRulesService.CreateRuleset', { service: 'firebaserules.googleapis.com' }))).toBeNull();
  });

  it('C2: functions v1 and v2 and the Cloud Run service behind them', () => {
    expect(rule(fx('update-function-v2'))).toBe('functionDeploy');
    for (const m of [
      'google.cloud.functions.v1.CloudFunctionsService.CreateFunction', 'google.cloud.functions.v1.CloudFunctionsService.UpdateFunction',
      'google.cloud.functions.v1.CloudFunctionsService.DeleteFunction', 'google.cloud.functions.v2.FunctionService.CreateFunction',
      'google.cloud.functions.v2.FunctionService.DeleteFunction', 'google.cloud.run.v2.Services.UpdateService',
      'google.cloud.run.v2.Services.CreateService', 'google.cloud.run.v1.Services.ReplaceService', 'google.cloud.run.v1.Services.DeleteService',
    ]) expect(rule(entry(m)), m).toBe('functionDeploy');
    expect(rule(entry('google.cloud.functions.v2.FunctionService.GenerateUploadUrl'))).toBeNull();
  });

  it('C3: secret writes by anyone, secret reads by anyone but the runtime account', () => {
    const sm = 'google.cloud.secretmanager.v1.SecretManagerService.';
    for (const m of ['AddSecretVersion', 'DestroySecretVersion', 'DisableSecretVersion', 'EnableSecretVersion', 'CreateSecret', 'DeleteSecret']) {
      expect(rule(entry(sm + m, { service: 'secretmanager.googleapis.com' })), m).toBe('secretChange');
    }
    expect(rule(fx('access-secret'))).toBe('secretChange');
    const mine = fx('access-secret');
    mine.protoPayload.authenticationInfo.principalEmail = RUNTIME;
    expect(rule(mine)).toBeNull();
    expect(rule(entry(sm + 'GetSecret', { service: 'secretmanager.googleapis.com' }))).toBeNull();
  });
});

describe('credentialChange (SetAccountInfo)', () => {
  it('password, email and both; nothing else', () => {
    const f = classifyAuditEntry(fx('setaccountinfo-password'), ctx);
    expect(f).toMatchObject({ rule: 'credentialChange', principal: '' });
    expect(f?.details).toMatchObject({ kind: 'password', uid: 'uid-test-1' });
    const m = 'google.cloud.identitytoolkit.v1.AccountManagementService.SetAccountInfo';
    const req = (request: unknown) => entry(m, { service: 'identitytoolkit.googleapis.com', principal: '', request });
    expect(classifyAuditEntry(req({ email: 'new@example.org' }), ctx)?.details['kind']).toBe('email');
    expect(classifyAuditEntry(req({ email: 'new@example.org', password: 'x' }), ctx)?.details['kind']).toBe('password,email');
    expect(rule(req({ displayName: 'x' }))).toBeNull();
    expect(rule(req(undefined))).toBeNull();
  });

  it('is skipped for our own runtime account', () => {
    const e = fx('setaccountinfo-password');
    e.protoPayload.authenticationInfo = { principalEmail: RUNTIME };
    expect(rule(e)).toBeNull();
  });
});

describe('W1 BulkDeleteDocuments', () => {
  it('flags a bulk delete by anyone but the runtime account', () => {
    const m = 'google.firestore.admin.v1.FirestoreAdmin.BulkDeleteDocuments';
    expect(rule(entry(m, { service: 'firestore.googleapis.com' }))).toBe('massWipe');
    expect(rule(entry(m, { service: 'firestore.googleapis.com', principal: RUNTIME }))).toBeNull();
  });
});
