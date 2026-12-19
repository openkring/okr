import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AuditContext, classifyAuditEntry, isAuditHeartbeat } from './audit-entry';

const RUNTIME = 'functions-runtime@proj-test.iam.gserviceaccount.com';
const ctx: AuditContext = {
  runtimeSa: RUNTIME, trustedExporters: ['backup@proj-test.iam.gserviceaccount.com'], canaryBucket: 'canary-bucket-test', projectId: 'proj-test',
};

interface Fx { protoPayload: { authenticationInfo: { principalEmail?: string }; resourceName: string; status: unknown } }
const fx = (name: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', `audit-${name}.json`), 'utf8')) as Fx;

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
/** our project number is known: the runtime account is the default compute account */
const NUMBER = '123456789';
const numbered: AuditContext = { ...ctx, runtimeSa: `${NUMBER}-compute@developer.gserviceaccount.com` };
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

  it('reports an internal error to onError and still returns null; an irrelevant entry reports nothing', () => {
    const errors: unknown[] = [];
    const onError = (err: unknown) => errors.push(err);
    const boom = { protoPayload: { get methodName(): string { throw new Error('boom'); } } };
    expect(classifyAuditEntry(boom, { ...ctx, onError })).toBeNull();
    expect(errors).toHaveLength(1);
    expect(classifyAuditEntry({}, { ...ctx, onError })).toBeNull();
    expect(classifyAuditEntry(entry('Unknown.Method'), { ...ctx, onError })).toBeNull();
    expect(errors).toHaveLength(1);
    expect(() => classifyAuditEntry(boom, { ...ctx, onError: () => { throw new Error('again'); } })).not.toThrow();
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
    expect(rule(upd({ softDeletePolicy: { retentionDurationSeconds: '604800' } }))).toBe('recoveryTampering'); // a set or changed duration: the log cannot prove it grew
    expect(rule(upd({ retentionPolicy: { retentionPeriod: '31536000' } }))).toBe('recoveryTampering');
    expect(rule(upd({ labels: { env: 'prod' } }))).toBeNull();
    expect(rule(entry('storage.buckets.delete', { service: 'storage.googleapis.com' }))).toBe('recoveryTampering');
  });

  it('the Storage gRPC names behave like their JSON counterparts', () => {
    const g = (m: string, request?: unknown) => entry('google.storage.v2.Storage.' + m, { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b1', request });
    expect(rule(g('DeleteBucket'))).toBe('recoveryTampering');
    expect(rule(g('LockBucketRetentionPolicy'))).toBe('recoveryTampering');
    expect(rule(g('UpdateBucket', { bucket: { softDeletePolicy: { retentionDuration: '0s' } }, updateMask: 'soft_delete_policy' }))).toBe('recoveryTampering');
    expect(rule(g('UpdateBucket', { bucket: { versioning: { enabled: false } } }))).toBe('recoveryTampering');
    expect(rule(g('UpdateBucket', { bucket: { versioning: { enabled: true } } }))).toBeNull();
    expect(rule(g('UpdateBucket', { bucket: { labels: { a: 'b' } } }))).toBeNull();
    expect(rule(g('UpdateBucket'))).toBe('recoveryTampering'); // nothing readable
    expect(rule(g('WriteObject'))).toBeNull();
    expect(rule(entry('storage.buckets.lockRetentionPolicy', { service: 'storage.googleapis.com' }))).toBe('recoveryTampering');
  });

  it('log sink deleted or disabled', () => {
    const lg = { service: 'logging.googleapis.com' };
    expect(rule(entry('google.logging.v2.ConfigServiceV2.DeleteSink', lg))).toBe('recoveryTampering');
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { sink: { name: 's', disabled: true }, updateMask: 'disabled' } }))).toBe('recoveryTampering');
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { updateMask: 'disabled' } }))).toBe('recoveryTampering');
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { sink: { disabled: false }, updateMask: 'disabled' } }))).toBeNull();
    expect(rule(entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request: { sink: { description: 'x' }, updateMask: 'description' } }))).toBeNull();
  });

  it('log sink: a changed filter, exclusion, scope or destination, or an unreadable body', () => {
    const lg = { service: 'logging.googleapis.com' };
    const upd = (request?: unknown) => entry('google.logging.v2.ConfigServiceV2.UpdateSink', { ...lg, request });
    expect(rule(upd({ sink: { filter: 'severity>=ERROR' }, updateMask: 'filter' }))).toBe('recoveryTampering');
    expect(rule(upd({ updateMask: 'exclusions' }))).toBe('recoveryTampering');
    expect(rule(upd({ sink: { includeChildren: false } }))).toBe('recoveryTampering');
    expect(rule(upd({ sink: { destination: 'storage.googleapis.com/other' } }))).toBe('recoveryTampering');
    expect(rule(upd())).toBe('recoveryTampering');
    expect(rule(upd({ sinkName: 'projects/proj-test/sinks/s' }))).toBe('recoveryTampering');
    expect(rule(upd({ sinkName: 'projects/proj-test/sinks/s', uniqueWriterIdentity: true }))).toBe('recoveryTampering');
    expect(rule(upd({ '@type': 'type.googleapis.com/google.logging.v2.UpdateSinkRequest' }))).toBe('recoveryTampering');
  });

  it('logging exclusions, settings and bucket retention', () => {
    const lg = { service: 'logging.googleapis.com' };
    const m = 'google.logging.v2.ConfigServiceV2.';
    for (const x of ['CreateExclusion', 'UpdateExclusion', 'DeleteExclusion', 'UpdateSettings']) expect(rule(entry(m + x, lg)), x).toBe('recoveryTampering');
    const ub = (request?: unknown) => entry(m + 'UpdateBucket', { ...lg, request });
    expect(rule(ub({ bucket: { retentionDays: 1 }, updateMask: 'retention_days' }))).toBe('recoveryTampering');
    expect(rule(ub())).toBe('recoveryTampering');
    const uba = (request?: unknown) => entry(m + 'UpdateBucketAsync', { ...lg, request });
    expect(rule(uba({ bucket: { retentionDays: 1 }, updateMask: 'retention_days' }))).toBe('recoveryTampering');
    expect(rule(uba())).toBe('recoveryTampering');
    expect(rule(uba({ bucket: { description: 'x' }, updateMask: 'description' }))).toBeNull();
    expect(rule(ub({ bucket: { description: 'x' }, updateMask: 'description' }))).toBeNull();
  });

  it('SetIamPolicy that changes auditConfigs, from the legacy serviceData or from metadata', () => {
    expect(rule(fx('setiam-auditconfig'))).toBe('recoveryTampering');
    const e = entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', metadata: { policyDelta: { auditConfigDeltas: [{ action: 'REMOVE' }], bindingDeltas: [{ action: 'ADD', role: 'roles/editor', member: 'user:a@example.org' }] } } });
    const f = classifyAuditEntry(e, ctx);
    expect(f?.rule).toBe('iamChange'); // an added binding wins: only W5 can lock
    expect(f?.details).toMatchObject({ alsoAuditConfig: 'true', role: 'roles/editor' });
    expect(f?.details['alsoIamChange']).toBeUndefined();
    const onlyAudit = classifyAuditEntry(fx('setiam-auditconfig'), ctx);
    expect(onlyAudit?.rule).toBe('recoveryTampering');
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
    expect(rule(p({ policyDelta: {} }))).toBeNull(); // a delta without an added binding is a no-op
    expect(rule(p({ policyDelta: { bindingDeltas: [] } }))).toBeNull();
    expect(classifyAuditEntry(p(undefined), ctx)?.details['delta']).toBe('unknown'); // no delta at all: judged conservatively
    expect(rule(p({ '@type': 'type.googleapis.com/google.iam.v1.logging.AuditData' }))).toBe('iamChange');
  });

  it('skips a project binding only for a Google service agent with a serviceAgent role, each condition alone', () => {
    const p = (role: string, member: string) => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: delta('ADD', role, member) });
    const agent = 'serviceAccount:service-123456789@gcp-sa-firestore.iam.gserviceaccount.com';
    expect(rule(p('roles/firestore.serviceAgent', agent))).toBeNull();
    expect(rule(p('roles/run.serviceAgent', 'serviceAccount:service-123456789@serverless-robot-prod.iam.gserviceaccount.com'))).toBeNull();
    expect(rule(p('roles/firestore.serviceAgent', 'serviceAccount:attacker@example.org'))).toBe('iamChange'); // role alone
    expect(rule(p('roles/firestore.serviceAgent', 'serviceAccount:service-123456789@proj-test.iam.gserviceaccount.com'))).toBe('iamChange');
    expect(rule(p('roles/firestore.serviceAgent', 'user:a@example.org'))).toBe('iamChange');
    expect(rule(p('roles/editor', agent))).toBe('iamChange'); // member alone
    expect(rule(p('roles/viewer', agent))).toBe('iamChange');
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
    expect(rule(bucket(delta('ADD', 'roles/storage.objectViewer', 'serviceAccount:service-1234@gcp-sa-pubsub.iam.gserviceaccount.com')))).toBe('iamChange'); // whose agent it is cannot be told
  });

  it('exempts only a predefined serviceAgent role, never a custom one or a privileged one', () => {
    const p = (role: string) => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: delta('ADD', role, 'serviceAccount:service-123456789@gcp-sa-firestore.iam.gserviceaccount.com') });
    expect(rule(p('roles/firestore.serviceAgent'))).toBeNull();
    expect(rule(p('projects/proj-test/roles/evil.serviceAgent'))).toBe('iamChange');
    expect(rule(p('organizations/1/roles/evil.serviceAgent'))).toBe('iamChange');
    expect(rule(p('roles/owner.serviceAgent'))).toBe('iamChange');
  });

  it('exempts every predefined role named ...ServiceAgent (any prefix), not a custom one, and a few exact system roles', () => {
    const agent = 'serviceAccount:service-123456789@gcp-sa-firebase.iam.gserviceaccount.com';
    const p = (role: string, member = agent) => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: delta('ADD', role, member) });
    expect(rule(p('roles/firebase.managementServiceAgent'))).toBeNull();
    expect(rule(p('roles/aiplatform.customCodeServiceAgent'))).toBeNull();
    expect(rule(p('projects/proj-test/roles/firebase.managementServiceAgent'))).toBe('iamChange');
    expect(rule(p('organizations/1/roles/aiplatform.customCodeServiceAgent'))).toBe('iamChange');
    for (const role of ['roles/firebaserules.system', 'roles/cloudbuild.builds.builder', 'roles/config.agent']) {
      expect(rule(p(role)), role).toBeNull();
      expect(rule(p(role, 'user:a@example.org')), role).toBe('iamChange');
    }
    expect(rule(p('roles/cloudbuild.builds.builder2'))).toBe('iamChange'); // exact matches only
    expect(rule(p('roles/config.agentx'))).toBe('iamChange');
  });

  it('knows the further agent domains and the cloudbuild account', () => {
    const p = (member: string) => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: delta('ADD', 'roles/cloudbuild.builds.builder', member) });
    for (const d of ['service-networking', 'service-consumer-management', 'cloud-tpu', 'storage-transfer-service', 'security-center-api', 'bigquery-encryption',
      'gcp-ri-aiplatform', 'gcp-ri-contactcenterinsights', 'gcp-ri-identitypool']) {
      expect(rule(p(`serviceAccount:service-123456789@${d}.iam.gserviceaccount.com`)), d).toBeNull();
    }
    expect(classifyAuditEntry(p('serviceAccount:123456789@cloudbuild.gserviceaccount.com'), numbered)).toBeNull();
    expect(rule(p('serviceAccount:123456789@cloudbuild.gserviceaccount.com.evil.org'))).toBe('iamChange');
  });

  it('an agent of another project is foreign when our project number is known from the runtime account', () => {
    const own = numbered;
    const project = (member: string) => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: delta('ADD', 'roles/firestore.serviceAgent', member) });
    const bucket = (member: string) => entry('storage.setIamPermissions', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b', serviceData: delta('ADD', 'roles/storage.objectViewer', member) });
    const mine = 'serviceAccount:service-123456789@gcp-sa-firestore.iam.gserviceaccount.com';
    const other = 'serviceAccount:service-999999999@gcp-sa-firestore.iam.gserviceaccount.com';
    expect(classifyAuditEntry(project(mine), own)).toBeNull();
    expect(classifyAuditEntry(project(other), own)?.rule).toBe('iamChange');
    expect(classifyAuditEntry(bucket(mine), own)).toBeNull();
    expect(classifyAuditEntry(bucket(other), own)?.rule).toBe('iamChange');
    expect(classifyAuditEntry(project('serviceAccount:999999999@cloudservices.gserviceaccount.com'), own)?.rule).toBe('iamChange');
  });

  describe('our project number is unknown (a custom runtime account, or none)', () => {
    const BUILD = ['serviceAccount:123456789@cloudbuild.gserviceaccount.com', 'serviceAccount:123456789@cloudservices.gserviceaccount.com'];
    const AGENTS = [
      'serviceAccount:service-123456789@gcp-sa-firestore.iam.gserviceaccount.com', 'serviceAccount:service-123456789@gs-project-accounts.iam.gserviceaccount.com',
      'serviceAccount:bq-123456789@bigquery-encryption.iam.gserviceaccount.com', 'serviceAccount:project-123456789@storage-transfer-service.iam.gserviceaccount.com',
    ];
    const on = (service: string, resource: string, role: string, member: string) => entry('SetIamPolicy', { service, resource, serviceData: delta('ADD', role, member) });
    const bucket = (member: string) => on('storage.googleapis.com', 'projects/_/buckets/b', 'roles/storage.objectViewer', member);
    const project = (role: string, member: string) => on('cloudresourcemanager.googleapis.com', 'projects/proj-test', role, member);

    it.each([...AGENTS, ...BUILD])('%s on a single resource is foreign, and our own one is not once the number is known', (member) => {
      for (const runtimeSa of [RUNTIME, '']) expect(classifyAuditEntry(bucket(member), { ...ctx, runtimeSa })?.rule).toBe('iamChange');
      expect(classifyAuditEntry(bucket(member), numbered)).toBeNull();
      expect(classifyAuditEntry(bucket(member.replace(NUMBER, '999999999')), numbered)?.rule).toBe('iamChange');
    });

    it.each(AGENTS)('%s with a serviceAgent role on the project stays exempt', (member) =>
      expect(rule(project('roles/storagetransfer.serviceAgent', member))).toBeNull());

    it.each(BUILD)('%s on the project is foreign', (member) => {
      expect(rule(project('roles/cloudbuild.builds.builder', member))).toBe('iamChange');
      expect(classifyAuditEntry(project('roles/cloudbuild.builds.builder', member), numbered)).toBeNull();
    });
  });

  it('knows the listed Google service agents explicitly, not by wildcard', () => {
    const p = (member: string, role = 'roles/dlp.serviceAgent') => entry('SetIamPolicy', { service: 'cloudresourcemanager.googleapis.com', serviceData: delta('ADD', role, member) });
    for (const d of ['gcp-gae-service', 'gae-api-prod', 'container-analysis', 'cloud-redis', 'cloud-memcache-sa', 'cloud-filer', 'dlp-api', 'dataflow-service-producer-prod',
      'dataproc-accounts', 'cloudcomposer-accounts', 'cloud-ml', 'remotebuildexecution', 'gs-project-accounts']) {
      expect(rule(p(`serviceAccount:service-123456789@${d}.iam.gserviceaccount.com`)), d).toBeNull();
    }
    expect(rule(p('serviceAccount:service-123456789@gcp-sa-evil.iam.gserviceaccount.com.attacker.org'))).toBe('iamChange');
    expect(rule(p('serviceAccount:service-123456789@not-listed.iam.gserviceaccount.com'))).toBe('iamChange');
    const topic = entry('google.pubsub.v1.IAMPolicy.SetIamPolicy', { service: 'pubsub.googleapis.com', resource: 'projects/proj-test/topics/t',
      serviceData: delta('ADD', 'roles/pubsub.publisher', 'serviceAccount:service-123456789@gs-project-accounts.iam.gserviceaccount.com') });
    expect(classifyAuditEntry(topic, numbered)).toBeNull();
  });

  it('a default compute account is ours only when it is the runtime account; an undefined projectId counts the account as foreign', () => {
    const bucket = (member: string) => entry('storage.setIamPermissions', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b', serviceData: delta('ADD', 'roles/storage.objectViewer', member) });
    const compute = 'serviceAccount:111222333444-compute@developer.gserviceaccount.com';
    expect(classifyAuditEntry(bucket(compute), ctx)?.rule).toBe('iamChange');
    expect(classifyAuditEntry(bucket(compute), { ...ctx, runtimeSa: '111222333444-compute@developer.gserviceaccount.com' })).toBeNull();
    expect(classifyAuditEntry(bucket(compute), { ...ctx, runtimeSa: '111222333444-COMPUTE@developer.gserviceaccount.com' })).toBeNull();
    expect(classifyAuditEntry(bucket(compute), { ...ctx, runtimeSa: '' })?.rule).toBe('iamChange');
    expect(classifyAuditEntry(bucket('serviceAccount:x@proj-test.iam.gserviceaccount.com'), { ...ctx, projectId: undefined as unknown as string })?.rule).toBe('iamChange');
  });

  it('on a bucket or a secret a missing delta is judged conservatively, on a Run service or function it is not', () => {
    const bucket = entry('storage.setIamPermissions', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b' });
    expect(classifyAuditEntry(bucket, ctx)?.details['delta']).toBe('unknown');
    const secret = entry('google.cloud.secretmanager.v1.SecretManagerService.SetIamPolicy', { service: 'secretmanager.googleapis.com', resource: 'projects/1/secrets/S' });
    expect(rule(secret)).toBe('iamChange');
    expect(rule(entry('google.cloud.run.v2.Services.SetIamPolicy', { service: 'run.googleapis.com', resource: 'projects/proj-test/locations/l/services/s' }))).toBeNull();
  });

  it('on a single resource: owner or admin anywhere in the role, any person, group, domain or foreign account', () => {
    const bucket = (role: string, member: string) =>
      entry('storage.setIamPermissions', { service: 'storage.googleapis.com', resource: 'projects/_/buckets/b', serviceData: delta('ADD', role, member) });
    const own = 'serviceAccount:x@proj-test.iam.gserviceaccount.com';
    expect(rule(bucket('roles/storage.objectAdmin', own))).toBe('iamChange');
    expect(rule(bucket('roles/storage.legacyBucketOwner', own))).toBe('iamChange');
    expect(rule(bucket('roles/storage.objectViewer', 'user:a@example.org'))).toBe('iamChange');
    expect(rule(bucket('roles/storage.objectViewer', 'group:g@example.org'))).toBe('iamChange');
    expect(rule(bucket('roles/storage.objectViewer', 'domain:example.org'))).toBe('iamChange');
    expect(rule(bucket('roles/storage.objectViewer', 'serviceAccount:evil@other-project.iam.gserviceaccount.com'))).toBe('iamChange');
    expect(rule(bucket('roles/storage.objectViewer', own))).toBeNull();
    expect(rule(bucket('roles/storage.objectViewer', 'serviceAccount:proj-test@appspot.gserviceaccount.com'))).toBeNull();
    const run = (role: string, member: string) =>
      entry('google.cloud.run.v2.Services.SetIamPolicy', { service: 'run.googleapis.com', resource: 'projects/proj-test/locations/l/services/s', serviceData: delta('ADD', role, member) });
    expect(rule(run('roles/run.invoker', 'user:a@example.org'))).toBeNull(); // the deploy pattern is exempt
    expect(rule(run('roles/run.viewer', 'user:a@example.org'))).toBe('iamChange');
    expect(rule(bucket('roles/run.invoker', 'allUsers'))).toBe('iamChange'); // the exemption is for Run and Functions only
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

  it('is raised by our own runtime account too, marked, and never with an empty canary bucket', () => {
    const e = fx('storage-canary-get');
    expect(classifyAuditEntry(e, { ...ctx, canaryBucket: '' })).toBeNull();
    expect(classifyAuditEntry(e, ctx)?.details).not.toHaveProperty('ownAccount');
    e.protoPayload.authenticationInfo.principalEmail = RUNTIME;
    expect(classifyAuditEntry(e, ctx)).toMatchObject({ rule: 'canary', details: { ownAccount: 'true' } });
  });

  describe('heartbeat', () => {
    const read = (o: { method?: string; object?: string; principal?: string; status?: unknown } = {}) => entry(o.method ?? 'storage.objects.get', {
      service: 'storage.googleapis.com', principal: o.principal ?? RUNTIME, status: o.status,
      resource: `projects/_/buckets/canary-bucket-test${o.object ?? '/objects/heartbeat'}`, logName: 'projects/proj-test/logs/cloudaudit.googleapis.com%2Fdata_access',
    });

    it.each([['a read', read()], ['a denied read', read({ status: { code: 7 } })], ['the gRPC name', read({ method: 'google.storage.v2.Storage.ReadObject' })]])(
      '%s of the one object by our own account is the heartbeat, not W9', (_n, e) => {
        expect(isAuditHeartbeat(e, ctx)).toBe(true);
        expect(rule(e)).toBeNull();
      });

    it.each([
      ['another account', read({ principal: 'ops@example.org' })], ['a listing', read({ method: 'storage.objects.list', object: '' })],
      ['a listing with the prefix', read({ method: 'storage.objects.list' })], ['another object', read({ object: '/objects/decoy.pdf' })],
      ['an object below that name', read({ object: '/objects/heartbeat/decoy.pdf' })], ['an object with that ending', read({ object: '/objects/x/objects/heartbeat' })],
    ])('%s is W9', (_n, e) => {
      expect(isAuditHeartbeat(e, ctx)).toBe(false);
      expect(rule(e)).toBe('canary');
    });

    it('is never recognised without our own account or a canary bucket, and never throws', () => {
      expect(isAuditHeartbeat(read({ principal: '' }), { ...ctx, runtimeSa: '' })).toBe(false);
      expect(isAuditHeartbeat(read(), { ...ctx, canaryBucket: '' })).toBe(false);
      for (const bad of [null, undefined, 5, {}, { protoPayload: [] }]) expect(isAuditHeartbeat(bad, ctx)).toBe(false);
    });
  });

  it('still counts a denied read of a decoy', () => {
    const e = fx('storage-canary-get');
    e.protoPayload.status = { code: 7 };
    expect(rule(e)).toBe('canary');
  });
});

describe('W4: the audit path itself', () => {
  const pubsub = (method: string, resource: string) => entry(method, { service: 'pubsub.googleapis.com', resource });

  it.each([
    ['google.pubsub.v1.Publisher.DeleteTopic', 'projects/proj-test/topics/security-audit'], ['google.pubsub.v1.Publisher.UpdateTopic', 'projects/proj-test/topics/security-audit'],
    ['google.pubsub.v1.Subscriber.DeleteSubscription', 'projects/proj-test/subscriptions/eventarc-europe-west6-securityaudit-123456-sub-789'],
    ['google.pubsub.v1.Subscriber.UpdateSubscription', 'projects/proj-test/subscriptions/gcf-securityAudit-europe-west6-security-audit'],
    ['tech.pubsub.PublisherService.DeleteTopic', 'projects/proj-test/topics/other'], ['google.pubsub.v1.Subscriber.DeleteSubscription', ''],
  ])('%s of %s is tampering', (method, resource) => expect(rule(pubsub(method, resource))).toBe('recoveryTampering'));

  it('not the Eventarc subscription of another function, and not a new topic', () => {
    expect(rule(pubsub('google.pubsub.v1.Subscriber.DeleteSubscription', 'projects/proj-test/subscriptions/eventarc-europe-west6-onpersonwrite-123456-sub-789'))).toBeNull();
    expect(rule(pubsub('google.pubsub.v1.Publisher.CreateTopic', 'projects/proj-test/topics/security-audit'))).toBeNull();
  });
});

describe('C1-C4 infraChange', () => {
  it.each(['v1', 'v1beta'])('C4: App Check enforcement changed (%s), off only when the mode says so', (v) => {
    const e = (method: string, request?: unknown) => classifyAuditEntry(entry(`google.firebase.appcheck.${v}.ConfigService.${method}`, { service: 'firebaseappcheck.googleapis.com', request }), ctx);
    const enforcement = (f: ReturnType<typeof e>) => f?.rule === 'appCheckChange' && f.details['enforcement'];
    expect(enforcement(e('UpdateService'))).toBe('unknown');
    expect(enforcement(e('UpdateService', { service: { enforcementMode: 'UNENFORCED' } }))).toBe('off');
    expect(enforcement(e('UpdateService', { service: { enforcement_mode: 'ENFORCED' } }))).toBe('changed');
    expect(enforcement(e('UpdateService', { service: { enforcementMode: 2 } }))).toBe('unknown');
    expect(enforcement(e('BatchUpdateServices', { requests: [{ service: { enforcementMode: 'ENFORCED' } }, { service: { enforcementMode: 'OFF' } }] }))).toBe('off');
    expect(e('GetService')).toBeNull();
  });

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

  it('reads the uid from the request, then the response, then the metadata; a missing uid still yields a finding', () => {
    const m = 'google.cloud.identitytoolkit.v1.AccountManagementService.SetAccountInfo';
    const e = (o: Opts & { response?: unknown }) => {
      const x = entry(m, { service: 'identitytoolkit.googleapis.com', principal: '', ...o }) as { protoPayload: Record<string, unknown> };
      x.protoPayload['response'] = o.response;
      return x;
    };
    expect(classifyAuditEntry(e({ request: { password: 'x', localId: 'r1' }, response: { localId: 's1' } }), ctx)?.details['uid']).toBe('r1');
    expect(classifyAuditEntry(e({ request: { password: 'x' }, response: { localId: 's1' } }), ctx)?.details['uid']).toBe('s1');
    expect(classifyAuditEntry(e({ request: { password: 'x' }, metadata: { localId: 'm1' } }), ctx)?.details['uid']).toBe('m1');
    const none = classifyAuditEntry(e({ request: { email: 'a@example.org' } }), ctx);
    expect(none?.rule).toBe('credentialChange');
    expect(none?.details['uid']).toBe('');
  });

  it('ResetPassword (a reset through the mailed link) is a password change; the uid may be missing', () => {
    const m = 'google.cloud.identitytoolkit.v1.AccountManagementService.ResetPassword';
    const e = (o: Opts) => entry(m, { service: 'identitytoolkit.googleapis.com', principal: '', ...o });
    const f = classifyAuditEntry(e({ request: { oobCode: 'x', newPassword: 'y', localId: 'r1' } }), ctx);
    expect(f).toMatchObject({ rule: 'credentialChange', details: { kind: 'password', uid: 'r1' } });
    expect(classifyAuditEntry(e({}), ctx)).toMatchObject({ rule: 'credentialChange', details: { kind: 'password', uid: '' } });
    expect(classifyAuditEntry(e({ principal: RUNTIME }), ctx)).toBeNull();
  });

  it('is skipped for our own runtime account', () => {
    const e = fx('setaccountinfo-password');
    e.protoPayload.authenticationInfo = { principalEmail: RUNTIME };
    expect(rule(e)).toBeNull();
  });
});

describe('accountOff', () => {
  const call = (method: string, request?: unknown, principal?: string) =>
    classifyAuditEntry(entry(`google.cloud.identitytoolkit.v1.AccountManagementService.${method}`, { service: 'identitytoolkit.googleapis.com', principal, request }), ctx);

  it('names the accounts that were disabled or deleted, by our own functions too', () => {
    expect(call('SetAccountInfo', { localId: 'u1', disableUser: true })).toMatchObject({ rule: 'accountOff', details: { uids: 'u1' } });
    expect(call('DeleteAccount', { localId: 'u1' }, RUNTIME)).toMatchObject({ rule: 'accountOff', details: { uids: 'u1' } });
    expect(call('BatchDeleteAccounts', { localIds: ['u1', 'u2', 'u1'], force: true })).toMatchObject({ rule: 'accountOff', details: { uids: 'u1,u2' } });
  });

  it('is no finding when the account is enabled again or the entry names nobody', () => {
    expect(call('SetAccountInfo', { localId: 'u1', disableUser: false })).toBeNull();
    expect(call('DeleteAccount', {})).toBeNull();
    expect(call('BatchDeleteAccounts')).toBeNull();
  });
});

describe('W1 BulkDeleteDocuments', () => {
  it('flags a bulk delete by anyone but the runtime account', () => {
    const m = 'google.firestore.admin.v1.FirestoreAdmin.BulkDeleteDocuments';
    expect(rule(entry(m, { service: 'firestore.googleapis.com' }))).toBe('massWipe');
    expect(rule(entry(m, { service: 'firestore.googleapis.com', principal: RUNTIME }))).toBeNull();
  });
});
